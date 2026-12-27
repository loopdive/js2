// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Runs a loop in one of two copies, by a check of its bounds in front of it (#9659, ADR-0023 B):
 *
 *     for (; i < n; i++) sum += list[i];
 *       →   if (abs(n) <= 2 ** 30) for (; i < n; i++) …   // the ranges prove that i is an int32
 *           else for (; i < n; i++) …                     // a greater bound, or NaN
 *
 * Where the loop also computes an index from the bound, as in `list[y * n + x]`, the check is whether `n` is an integer.
 *
 * Both copies compute with f64: `narrowIntegers` picks the words afterwards, for each slot. So the first copy has slots of
 * its own. The ranges also decide here, by a trial, whether that saves a conversion of a counter. A loop where it does not
 * stays as it is.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { MAX_CHECKED_BOUND } from "../analysis/counter-bounds.js";
import { effectsOf } from "../analysis/effects.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import { CopyBudget, LabelRanges, LoopCopy, type CopyLabels, withoutInstructions } from "../analysis/loop-copies.js";
import { seesEarlierRun, seesLoop } from "../analysis/loop-slots.js";
import { isIrLoop, slotSsaOf, type IrLoop, type SlotSsa } from "../analysis/slot-ssa.js";
import { savedConversions, unprovenBoundsOf, type UnprovenBounds } from "../analysis/unproven-bounds.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { labelOf } from "../core/labels.js";
import {
  flatMapArray,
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
import { countInstrs, renameInstrOperands } from "./inline-small.js";
import { NewValues } from "./new-values.js";
import { rewriteBuffer } from "./rewriting.js";

/** Each round goes through the whole function. In a nest, the next round is about the loops one level further in. */
const MAX_ROUNDS = 4;

/** The index `(y * n + x) * 4` of two counters below a size `n` is an int32 for all sizes up to this. */
const GREATEST_SIZE = 2 ** 14 - 1;

type RangesOf = (fn: IrFunction) => IntegerRanges;

/** `fn` with a second copy of the loops that gain integers by a check. */
export function checkLoopBounds(
  fn: IrFunction,
  rangesOf: RangesOf,
  allocations: AllocSiteRegistry | undefined,
): IrFunction {
  // A counted string append is planned for one place in the function.
  if (countInstrs(fn, isIrLoop) === 0 || hasCountedStringAppend(fn)) return fn;
  const ssa = slotSsaOf(fn);
  const chosen = ssa ? new LoopChoice(fn, rangesOf, ssa).chosen() : [];
  return chosen.length > 0 ? withChecks(fn, chosen, allocations) : fn;
}

/** What a check tests of the bounds in front of the loop, and what the checked copy reads in place of them. */
interface BoundCheck {
  readonly cond: IrValueId;
  readonly replaced: ReadonlyMap<IrValueId, IrValueId>;
}
type EmitCheck = (bounds: readonly IrValueId[], loop: IrLoop, values: NewValues, out: IrInstr[]) => BoundCheck;

/** A loop that a check may serve. */
interface UnprovenLoop {
  readonly loop: IrLoop;
  readonly unproven: UnprovenBounds;
  /** What the checked copy keeps in slots of its own, each with whether it hands it back. */
  readonly variables: ReadonlyMap<number, boolean>;
  /** The labels that the loop sets. */
  readonly labels: ReadonlySet<IrLabelId>;
  readonly isInTry: boolean;
}

/** One with a check, and how many conversions that saves. */
interface CheckedLoop extends UnprovenLoop {
  readonly check: EmitCheck;
  readonly saved: number;
}

const isServed = ({ unproven, saved }: CheckedLoop): boolean => saved === unproven.conversions.length;

class LoopChoice {
  private readonly ranges: IntegerRanges;

  constructor(
    private readonly fn: IrFunction,
    private readonly rangesOf: RangesOf,
    private readonly ssa: SlotSsa,
  ) {
    this.ranges = rangesOf(fn);
  }

  /**
   * The outermost loops that a check serves in full are copied with all loops in them. Otherwise one in it runs more
   * often, and so goes first.
   */
  chosen(): readonly CheckedLoop[] {
    const chosen: CheckedLoop[] = [];
    const servedInPart: CheckedLoop[] = [];
    let open = this.fn.blocks.flatMap(({ instrs }) => this.outermostIn(instrs, false));
    for (let round = 0; round < MAX_ROUNDS && open.length > 0; round++)
      open = this.best(open).flatMap((checked) => {
        if (checked.saved > 0) (isServed(checked) ? chosen : servedInPart).push(checked);
        return isServed(checked) ? [] : this.outermostInside(checked.loop, checked.isInTry);
      });
    for (const candidate of servedInPart.reverse()) {
      const inside = instructionsOf(candidate.loop);
      if (!chosen.some(({ loop }) => inside.has(loop))) chosen.push(candidate);
    }
    const budget = new CopyBudget();
    return chosen.filter(({ loop }) => {
      const fits = budget.allows(loop);
      if (fits) budget.spend(loop);
      return fits;
    });
  }

  /** Each of `loops` with the check that saves more. Where both do, the one that also lets fractions through. */
  private best(loops: readonly UnprovenLoop[]): readonly CheckedLoop[] {
    const finite = this.tried(loops, areFinite);
    if (finite.every(isServed)) return finite;
    const whole = this.tried(loops, areWhole);
    return finite.map((checked, index) => (whole[index]!.saved > checked.saved ? whole[index]! : checked));
  }

  private tried(loops: readonly UnprovenLoop[], check: EmitCheck): readonly CheckedLoop[] {
    const checked = loops.map((loop) => ({ ...loop, check, saved: 0 }));
    const ranges = this.rangesOf(withChecks(this.fn, checked));
    return checked.map((loop) => ({ ...loop, saved: savedConversions(loop.unproven, ranges) }));
  }

  private outermostIn(buffer: readonly IrInstr[], isInTry: boolean): readonly UnprovenLoop[] {
    return buffer.flatMap((instr) => {
      const candidate = isIrLoop(instr) ? this.unprovenLoop(instr, isInTry) : undefined;
      return candidate ? [candidate] : this.outermostInside(instr, isInTry);
    });
  }

  private outermostInside(instr: IrInstr, isInTry: boolean): readonly UnprovenLoop[] {
    const found: UnprovenLoop[] = [];
    forEachNestedBuffer(instr, (buffer) => {
      found.push(...this.outermostIn(buffer, isInTry || instr.kind === "try"));
    });
    return found;
  }

  private unprovenLoop(loop: IrLoop, isInTry: boolean): UnprovenLoop | undefined {
    const unproven = new CopyBudget().allows(loop) ? unprovenBoundsOf(loop, this.ranges) : undefined;
    if (!unproven || this.isUsedOutside(loop, unproven)) return undefined;
    const labels = labelsIn(loop);
    // A handler or a `finally` runs before the copy could hand a variable of its own on.
    const keepsShared = isInTry || leavesThroughFinally(loop, labels);
    const written = [...effectsOf(loop).writeSlots].filter((slot) => usersIn(this.fn).isPlainSlot[slot]);
    const variables = new Map(written.map((slot) => [slot, this.outlives(slot, loop)]));
    if (keepsShared) for (const [slot, outlives] of variables) if (outlives) variables.delete(slot);
    const ownsCounters = [...unproven.counters.keys()].every((slot) => variables.has(slot));
    return ownsCounters ? { loop, unproven, variables, labels, isInTry } : undefined;
  }

  /**
   * Whether code behind `loop` uses a value of it, which only one of the copies would define: the condition runs in any
   * case, so that code may read what it computed. The computations of the bounds leave the loop.
   */
  private isUsedOutside(loop: IrLoop, { computations }: UnprovenBounds): boolean {
    const { users, isPassedOn } = usersIn(this.fn);
    const { sources } = readingOf(this.fn);
    const inside = instructionsOf(loop);
    const moved = new Set(computations);
    return [...inside].some(
      (instr) =>
        instr.result !== null &&
        !moved.has(instr) &&
        (isPassedOn[instr.result] === 1 || [...users.of(instr.result)].some((user) => !inside.has(sources[user]!))),
    );
  }

  /** Whether something behind `loop`, or its next run, reads what it wrote to `slot`. */
  private outlives(slot: number, loop: IrLoop): boolean {
    const inside = instructionsOf(loop);
    return [...usersIn(this.fn).reads.of(slot)].some((value) => {
      const read = value as IrValueId;
      const seesOlder = inside.has(this.ranges.defs.get(read)!) ? seesEarlierRun : seesLoop;
      return seesOlder(this.ssa.reaching.get(read)!, loop, inside);
    });
  }
}

/** `fn` with each of `loops` in two copies. Without `allocations` it is only good for a look at its ranges. */
function withChecks(fn: IrFunction, loops: readonly CheckedLoop[], allocations?: AllocSiteRegistry): IrFunction {
  const values = new NewValues(fn.valueCount);
  const slots = [...fn.slots!];
  const labels = new LabelRanges(fn);
  const copies = new Map<IrInstr, readonly IrInstr[]>();
  for (const checked of loops) {
    const second = new SecondCopy(labels.next(), values, checked.labels, allocations);
    copies.set(checked.loop, inTwoCopies(checked, second, slots, values));
  }
  const replaced = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => copies.get(instr) ?? mapNestedBuffers(instr, replaced));
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = replaced(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return { ...fn, blocks, slots, valueCount: values.valueCount };
}

/** The check, and the copies behind it. The first one keeps the values of the loop. */
function inTwoCopies(
  { loop, unproven: { bounds, computations }, variables, labels, check }: CheckedLoop,
  second: SecondCopy,
  slots: IrSlotDef[],
  values: NewValues,
): readonly IrInstr[] {
  const kept = withoutInstructions(loop, new Set(computations));
  const out = [...computations];
  const { cond, replaced } = check(bounds, loop, values, out);
  const first = withOwnSlots(renameInstrOperands(kept, replaced), variables, labels, slots, values);
  out.push({ ...statementIf(cond, first, second.of(kept)), site: loop.site });
  return out;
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
 * loop, and hand it back at each end of the loop where `variables` says so. `labels` are the ones that it sets.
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
    slots.push({ ...slots[slot]!, index: slots.length, name: `${slots[slot]!.name}#checked` });
  }
  const move = (from: number, to: number, out: IrInstr[]): void => {
    const value = values.number({ kind: "slot.read", slotIndex: from }, loop, out);
    out.push({ ...writeSlot(to, value), site: loop.site });
  };
  const moveOut = (out: IrInstr[]): void => {
    for (const [slot, outlives] of variables) if (outlives) move(ownOf.get(slot)!, slot, out);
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

/** Each bound is finite, by a limit that `CheckedMagnitudes` finds behind this. */
const areFinite: EmitCheck = (bounds, loop, values, out) => {
  const limit = values.constantNumber(MAX_CHECKED_BOUND, loop, out);
  const tests = bounds.map((rand) => {
    const lhs = values.number({ kind: "unary", op: "f64.abs", rand }, loop, out);
    return values.word({ kind: "binary", op: "f64.le", lhs, rhs: limit }, loop, out);
  });
  return { cond: allOf(tests, loop, values, out), replaced: new Map() };
};

/**
 * Each bound is an integer from 0 to `GREATEST_SIZE`, which the copy reads as `n & GREATEST_SIZE`. So `y * n + x` is one
 * too. Their bits also tell -0 from 0.
 */
const areWhole: EmitCheck = (bounds, loop, values, out) => {
  const rhs = values.constantWord(GREATEST_SIZE, loop, out);
  const replaced = new Map<IrValueId, IrValueId>();
  const bitsOf = (rand: IrValueId): IrValueId =>
    values.wide({ kind: "unary", op: "i64.reinterpret_f64", rand }, loop, out);
  const tests = bounds.map((bound) => {
    const whole = values.number({ kind: "binary", op: "js.bitand", lhs: bound, rhs }, loop, out);
    replaced.set(bound, whole);
    return values.word({ kind: "binary", op: "i64.eq", lhs: bitsOf(whole), rhs: bitsOf(bound) }, loop, out);
  });
  return { cond: allOf(tests, loop, values, out), replaced };
};

const allOf = (tests: readonly IrValueId[], loop: IrLoop, values: NewValues, out: IrInstr[]): IrValueId =>
  tests.reduce((lhs, rhs) => values.word({ kind: "binary", op: "i32.and", lhs, rhs }, loop, out));

/** Whether a jump out of `loop` may pass a `finally` in it, which can still write a variable. */
function leavesThroughFinally(loop: IrLoop, labels: ReadonlySet<IrLabelId>): boolean {
  const isWayOut = (instr: IrInstr): boolean => instr.kind === "br.label" && !labels.has(instr.label);
  return [...instructionsOf(loop)].some(
    (instr) => instr.kind === "try" && instr.finallyBody !== undefined && [...instructionsOf(instr)].some(isWayOut),
  );
}

/** The labels that `loop` sets. */
function labelsIn(loop: IrLoop): ReadonlySet<IrLabelId> {
  const setting = [...instructionsOf(loop)].filter(({ kind }) => kind !== "br.label");
  return new Set(setting.flatMap((instr) => labelOf(instr) ?? []));
}
