// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Runs a loop in one of two copies, by a check of its bounds in front of it (#9659, ADR-0023 B):
 *
 *     for (; i < n; i++) sum += list[i];
 *       →   if (abs(n) <= 2 ** 30) for (; i < n; i++) …   // the ranges prove that i is an int32
 *           else for (; i < n; i++) …                     // a greater bound, or NaN
 *
 * Both copies compute with f64: `narrowIntegers` picks the words afterwards, for each slot. So the first copy has slots of
 * its own. The ranges also decide here, by a trial, whether that saves a conversion of a counter. A loop where it does not
 * stays as it is.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { MAX_CHECKED_BOUND } from "../analysis/counter-bounds.js";
import { CopyBudget, LabelRanges, LoopCopy, type CopyLabels } from "../analysis/loop-copies.js";
import { hidesSlotUses, isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import { savedConversions, unprovenBoundsOf, type UnprovenBounds } from "../analysis/unproven-bounds.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { labelOf } from "../core/labels.js";
import {
  flatMapArray,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { statementIf, writeSlot } from "../core/statements.js";
import { readingOf, usersIn } from "../packed/reading.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { forkAllocInInstr } from "./alloc-discipline.js";
import { countInstrs } from "./inline-small.js";
import { NewValues } from "./new-values.js";
import { rewriteBuffer } from "./rewriting.js";

/** Each trial goes through the whole function. */
const MAX_TRIALS = 8;

type RangesOf = (fn: IrFunction) => IntegerRanges;

/** `fn` with a second copy of the loops that gain an int32 index by a check. */
export function checkLoopBounds(
  fn: IrFunction,
  rangesOf: RangesOf,
  allocations: AllocSiteRegistry | undefined,
): IrFunction {
  // A counted string append is planned for one place in the function.
  if (fn.asyncPlan || countInstrs(fn, isIrLoop) === 0 || hidesSlotUses(fn) || hasCountedStringAppend(fn)) return fn;
  return new LoopChecks(fn, rangesOf, allocations).apply();
}

class LoopChecks {
  private checked: IrFunction;
  private readonly ranges: IntegerRanges;
  private readonly labels: LabelRanges;
  private readonly budget = new CopyBudget();
  private trials = MAX_TRIALS;

  constructor(
    private readonly fn: IrFunction,
    private readonly rangesOf: RangesOf,
    private readonly allocations: AllocSiteRegistry | undefined,
  ) {
    this.checked = fn;
    this.ranges = rangesOf(fn);
    this.labels = new LabelRanges(fn);
  }

  apply(): IrFunction {
    for (const { instrs } of this.fn.blocks) for (const instr of instrs) this.visit(instr, false);
    return this.checked;
  }

  /**
   * Copies `instr`, or loops in it, and answers whether it did. The outermost loop that a check serves in full is copied
   * with all loops in it. Otherwise one in it runs more often, and so goes first.
   */
  private visit(instr: IrInstr, isInTry: boolean): boolean {
    const loop = isIrLoop(instr) ? instr : undefined;
    const unproven = loop && unprovenBoundsOf(loop, this.ranges);
    const checked = unproven && this.withCheck(loop, unproven, isInTry);
    const saved = checked ? savedConversions(unproven, this.rangesOf(checked)) : 0;
    const keep = (): true => {
      this.checked = checked!;
      this.budget.spend(loop!);
      return true;
    };
    if (checked && saved === unproven.conversions.length) return keep();
    let isCopied = false;
    forEachNestedBuffer(instr, (buffer) => {
      for (const nested of buffer) isCopied = this.visit(nested, isInTry || instr.kind === "try") || isCopied;
    });
    // Without a copy since, `checked` still is the function with one more.
    return isCopied || (saved > 0 && keep());
  }

  /** The function with `loop` in two copies. The first one, behind the check, keeps the values of the loop. */
  private withCheck(loop: IrLoop, unproven: UnprovenBounds, isInTry: boolean): IrFunction | undefined {
    if (this.trials === 0 || !this.budget.allows(loop)) return undefined;
    const { bounds, computations, counters } = unproven;
    const { checked } = this;
    const moved = new Set(computations);
    const variables = this.ownVariables(loop, moved, isInTry);
    if (!variables || ![...counters.keys()].every((slot) => variables.has(slot))) return undefined;
    this.trials--;

    const values = new NewValues(checked.valueCount);
    const slots = [...checked.slots!];
    const withoutMoved = (instr: IrInstr): IrInstr =>
      mapNestedBuffers(instr, (buffer) =>
        flatMapArray(buffer, (nested) => (moved.has(nested) ? [] : withoutMoved(nested))),
      );
    const kept = withoutMoved(loop);
    const labels = labelsIn(loop);
    const second = new SecondCopy(this.labels.next(), values, labels, this.allocations);
    const front = [...computations];
    const cond = areWithinLimit(bounds, loop, values, front);
    const first = withOwnSlots(kept, variables, labels, slots, values);
    front.push({ ...statementIf(cond, first, second.of(kept)), site: loop.site });

    const replaced = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
      flatMapArray(buffer, (instr) => (instr === loop ? front : mapNestedBuffers(instr, replaced)));
    const blocks = mapArray(checked.blocks, (block) => {
      const instrs = replaced(block.instrs);
      return instrs === block.instrs ? block : { ...block, instrs };
    });
    return { ...checked, blocks, slots, valueCount: values.valueCount };
  }

  /**
   * The numbers that `loop` writes and that a copy can keep in slots of its own, each with whether code outside of the loop
   * reads it. Nothing for a loop whose values are used outside, which only one of the copies would define: the condition
   * runs in any case, so code behind the loop may read what it computed. `moved` leaves the loop.
   */
  private ownVariables(
    loop: IrLoop,
    moved: ReadonlySet<IrInstr>,
    isInTry: boolean,
  ): ReadonlyMap<number, boolean> | undefined {
    const { users, reads, isPassedOn, isPlainSlot } = usersIn(this.fn);
    const { sources } = readingOf(this.fn);
    const inside = new Set<IrInstr>();
    const written = new Set<number>();
    forEachInstrDeep(loop, (instr) => {
      inside.add(instr);
      if (instr.kind === "slot.write" && isPlainSlot[instr.slotIndex]) written.add(instr.slotIndex);
    });
    const isUsedOutside = (value: number): boolean =>
      isPassedOn[value] === 1 || [...users.of(value)].some((user) => !inside.has(sources[user]!));
    for (const instr of inside)
      if (instr.result !== null && !moved.has(instr) && isUsedOutside(instr.result)) return undefined;

    const { defs } = this.ranges;
    const isReadOutside = (slot: number): boolean =>
      [...reads.of(slot)].some((read) => !inside.has(defs.get(read as IrValueId)!));
    // A handler or a `finally` runs before the copy could hand a variable of its own on.
    const keepsShared = isInTry || leavesThroughFinally(loop);
    const variables = [...written].map((slot) => [slot, isReadOutside(slot)] as const);
    return new Map(variables.filter(([, goesOut]) => !(keepsShared && goesOut)));
  }
}

/** The loop once more. A jump out of it still finds its target. */
class SecondCopy extends LoopCopy {
  constructor(
    labels: CopyLabels,
    values: NewValues,
    private readonly own: ReadonlySet<IrLabelId>,
    private readonly allocations: AllocSiteRegistry | undefined,
  ) {
    super(labels, () => values.next());
  }

  of(loop: IrInstr): IrInstr[] {
    return this.copied(loop);
  }

  protected copied(instr: IrInstr): IrInstr[] {
    return [forkAllocInInstr(this.renamed(instr), this.allocations)];
  }

  protected override withOwnLabel(instr: IrInstr): IrInstr {
    const label = labelOf(instr);
    return label !== undefined && this.own.has(label) ? super.withOwnLabel(instr) : instr;
  }
}

/**
 * `loop` with slots of its own for `variables`, which it adds to `slots`. They get what the variables hold in front of the
 * loop, and those that are read outside get it back at each end of the loop. `labels` are the ones that it sets.
 */
function withOwnSlots(
  loop: IrInstr,
  variables: ReadonlyMap<number, boolean>,
  labels: ReadonlySet<IrLabelId>,
  slots: IrSlotDef[],
  values: NewValues,
): readonly IrInstr[] {
  const ownOf = new Map<number, number>();
  for (const slot of variables.keys()) {
    ownOf.set(slot, slots.length);
    slots.push({ ...slots[slot]!, index: slots.length });
  }
  const move = (from: number, to: number, out: IrInstr[]): void => {
    const value = values.number({ kind: "slot.read", slotIndex: from }, loop, out);
    out.push({ ...writeSlot(to, value), site: loop.site });
  };
  const moveOut = (out: IrInstr[]): void => {
    for (const [slot, goesOut] of variables) if (goesOut) move(ownOf.get(slot)!, slot, out);
  };
  const out: IrInstr[] = [];
  for (const [slot, own] of ownOf) move(slot, own, out);
  out.push(
    ...rewriteBuffer([loop], (instr, rewritten) => {
      if (instr.kind === "br.label" && !labels.has(instr.label)) moveOut(rewritten);
      const own = instr.kind === "slot.read" || instr.kind === "slot.write" ? ownOf.get(instr.slotIndex) : undefined;
      rewritten.push(own === undefined ? instr : ({ ...instr, slotIndex: own } as IrInstr));
    }),
  );
  moveOut(out);
  return out;
}

/** Whether each of `bounds` is a number that `CheckedMagnitudes` knows a limit of behind this. */
function areWithinLimit(bounds: readonly IrValueId[], loop: IrInstr, values: NewValues, out: IrInstr[]): IrValueId {
  const limit = values.constantNumber(MAX_CHECKED_BOUND, loop, out);
  return bounds
    .map((rand) => {
      const lhs = values.number({ kind: "unary", op: "f64.abs", rand }, loop, out);
      return values.word({ kind: "binary", op: "f64.le", lhs, rhs: limit }, loop, out);
    })
    .reduce((lhs, rhs) => values.word({ kind: "binary", op: "i32.and", lhs, rhs }, loop, out));
}

/** Whether a way out of `loop` passes a `finally` in it, which may still write a variable. */
function leavesThroughFinally(loop: IrInstr): boolean {
  const own = labelsIn(loop);
  let [hasTry, jumpsOut] = [false, false];
  forEachInstrDeep(loop, (instr) => {
    hasTry ||= instr.kind === "try";
    jumpsOut ||= instr.kind === "br.label" && !own.has(instr.label);
  });
  return hasTry && jumpsOut;
}

/** The labels that `root` sets. */
function labelsIn(root: IrInstr): ReadonlySet<IrLabelId> {
  const labels = new Set<IrLabelId>();
  forEachInstrDeep(root, (instr) => {
    const label = instr.kind === "br.label" ? undefined : labelOf(instr);
    if (label !== undefined) labels.add(label);
  });
  return labels;
}
