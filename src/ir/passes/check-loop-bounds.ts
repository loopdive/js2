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
import { effectsOf } from "../analysis/effects.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import { CopyBudget } from "../analysis/loop-copies.js";
import { seesEarlierRun, seesLoop } from "../analysis/loop-slots.js";
import { isIrLoop, slotSsaOf, type IrLoop, type SlotDef, type SlotSsa } from "../analysis/slot-ssa.js";
import { savedConversions, unprovenBoundsOf, type UnprovenBounds } from "../analysis/unproven-bounds.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { labelOf } from "../core/labels.js";
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrLabelId, type IrValueId } from "../core/nodes.js";
import { readingOf, usersIn } from "../packed/reading.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { areFinite, areWhole, type EmitCheck } from "./bound-checks.js";
import { withChecks, type CheckedLoop, type UnprovenLoop } from "./checked-loop-copies.js";
import { countInstrs } from "./inline-small.js";

/** Each round goes through the whole function. In a nest, the next round is about the loops one level further in. */
const MAX_ROUNDS = 4;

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

  /**
   * Each of `loops` with the better check. Only a finite bound can be a large one. So a loop with one counter, which may
   * well make a million passes, keeps that check where it saves something.
   */
  private best(loops: readonly UnprovenLoop[]): readonly CheckedLoop[] {
    const finite = this.tried(loops, areFinite);
    if (finite.every(isServed)) return finite;
    const whole = this.tried(loops, areWhole);
    return finite.map((checked, index) => {
      const other = whole[index]!;
      const mayBeLong = checked.saved > 0 && checked.unproven.counters.size === 1;
      return other.saved > checked.saved && !mayBeLong ? other : checked;
    });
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
    if (!unproven) return undefined;
    const inside = instructionsOf(loop);
    if (this.isUsedOutside(inside, unproven)) return undefined;
    const labels = labelsIn(loop);
    // A handler or a `finally` runs before the copy could hand a variable of its own on.
    const keepsShared = isInTry || leavesThroughFinally(loop, labels);
    const written = [...effectsOf(loop).writeSlots].filter((slot) => usersIn(this.fn).isPlainSlot[slot]);
    const variables = new Map(written.map((slot) => [slot, this.outlives(slot, loop, inside)]));
    if (keepsShared) for (const [slot, outlives] of variables) if (outlives) variables.delete(slot);
    const ownsCounters = [...unproven.counters.keys()].every((slot) => variables.has(slot));
    return ownsCounters ? { loop, unproven, variables, labels, isInTry } : undefined;
  }

  /**
   * Whether code behind a loop uses a value from `inside` it, which only one of the copies would define: the condition
   * runs in any case, so that code may read what it computed. The computations of the bounds leave the loop.
   */
  private isUsedOutside(inside: ReadonlySet<IrInstr>, { computations }: UnprovenBounds): boolean {
    const { users, isPassedOn } = usersIn(this.fn);
    const { sources } = readingOf(this.fn);
    const moved = new Set(computations);
    return [...inside].some(
      (instr) =>
        instr.result !== null &&
        !moved.has(instr) &&
        (isPassedOn[instr.result] === 1 || [...users.of(instr.result)].some((user) => !inside.has(sources[user]!))),
    );
  }

  /** Whether something behind `loop`, or its next run, reads what it wrote to `slot`. */
  private outlives(slot: number, loop: IrLoop, inside: ReadonlySet<IrInstr>): boolean {
    const behind = new Set<SlotDef>();
    const inNextRun = new Set<SlotDef>();
    return [...usersIn(this.fn).reads.of(slot)].some((value) => {
      const read = value as IrValueId;
      const def = this.ssa.reaching.get(read)!;
      return inside.has(this.ranges.defs.get(read)!)
        ? seesEarlierRun(def, loop, inside, inNextRun)
        : seesLoop(def, loop, inside, behind);
    });
  }
}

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
