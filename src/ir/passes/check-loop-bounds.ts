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
import { conversionsFrom, savedConversions, type Conversion } from "../analysis/counter-conversions.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import { CopyBudget, sizeOf } from "../analysis/loop-copies.js";
import { outlives, slotsWrittenIn } from "../analysis/loop-slots.js";
import { isIrLoop, slotSsaOf, type IrLoop, type SlotSsa } from "../analysis/slot-ssa.js";
import { stringFillOf } from "../analysis/string-fill.js";
import { unprovenBoundsOf, type LoopContents, type UnprovenBounds } from "../analysis/unproven-bounds.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { labelOf } from "../core/labels.js";
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrLabelId, type IrValueId } from "../core/nodes.js";
import { readingOf, usersIn } from "../packed/reading.js";
import { areFinite, areWhole, areWords, fitsString, type EmitCheck } from "./bound-checks.js";
import { withChecks, type CheckedLoop, type UnprovenLoop } from "./checked-loop-copies.js";
import { countInstrs } from "./inline-small.js";

/** Each round goes through the whole function. In a nest, the next round is about the loops one level further in. */
const MAX_ROUNDS = 4;

/** The instructions of the loops that are looked at in one function: each asks who reads what it writes. */
const MAX_EXAMINED = 4000;

type RangesOf = (fn: IrFunction) => IntegerRanges;

/** `fn` with a second copy of the loops that gain integers by a check. */
export function checkLoopBounds(
  fn: IrFunction,
  rangesOf: RangesOf,
  allocations: AllocSiteRegistry | undefined,
  standalone: boolean,
): IrFunction {
  if (countInstrs(fn, isIrLoop) === 0) return fn;
  const ssa = slotSsaOf(fn);
  const chosen = ssa ? new LoopChoice(fn, rangesOf, ssa).chosen(standalone) : [];
  return chosen.length > 0 ? withChecks(fn, chosen, allocations) : fn;
}

/** A loop with what a check of its bounds may save. */
interface Candidate extends UnprovenLoop {
  readonly conversions: readonly Conversion[];
  readonly isInTry: boolean;
}

/** One with a check, and how many conversions that saves. */
interface Trial extends Candidate, CheckedLoop {
  readonly saved: number;
}

const isServed = ({ conversions, saved }: Trial): boolean => saved === conversions.length;

class LoopChoice {
  private readonly ranges: IntegerRanges;
  private readonly examined = new CopyBudget(MAX_EXAMINED);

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
  chosen(standalone: boolean): readonly CheckedLoop[] {
    const chosen: Trial[] = [];
    const servedInPart: Trial[] = [];
    let open = this.fn.blocks.flatMap(({ instrs }) => this.outermostIn(instrs, false));
    for (let round = 0; round < MAX_ROUNDS && open.length > 0; round++)
      open = this.best(open).flatMap((trial) => {
        if (trial.saved > 0) (isServed(trial) ? chosen : servedInPart).push(trial);
        return isServed(trial) ? [] : this.outermostInside(trial.loop, trial.isInTry);
      });
    for (const trial of servedInPart.reverse()) {
      const inside = instructionsOf(trial.loop);
      if (!chosen.some(({ loop }) => inside.has(loop))) chosen.push(trial);
    }
    const budget = new CopyBudget();
    return chosen
      .filter(({ loop }) => budget.take(sizeOf(loop)))
      .map((trial) => {
        const { bounds, computations } = trial.unproven;
        if (!standalone || trial.check !== areFinite || bounds.length !== 1 || computations.length) return trial;
        const fill = stringFillOf(this.fn, trial.loop, bounds[0]!, this.ranges, this.ssa);
        return fill ? { ...trial, check: fitsString(fill.units.size), fill } : trial;
      });
  }

  /**
   * Each of `loops` with the check that saves more. Prefer the less restrictive test on a tie. Try
   * integer offsets only for conversions left over after both checks of the bounds alone.
   */
  private best(loops: readonly Candidate[]): readonly Trial[] {
    const finite = this.tried(loops, areFinite);
    if (finite.every(isServed)) return finite;
    const whole = this.tried(loops, areWhole);
    const best = finite.map((trial, index) => (whole[index]!.saved > trial.saved ? whole[index]! : trial));
    const extra = best.flatMap((trial) => (isServed(trial) ? [] : this.withOffsets(trial)));
    if (extra.length === 0) return best;
    const words = new Map(this.tried(extra, areWords).map((trial) => [trial.loop, trial]));
    return best.map((trial) => {
      const checked = words.get(trial.loop);
      return checked && checked.saved > trial.saved ? checked : trial;
    });
  }

  /** For (offset + i) & mask, checking i alone leaves a ToInt32 in every pass.
   * Only consider parameters, which need no code moved out of the loop. */
  private withOffsets(trial: Trial): Candidate[] {
    const { bounds } = trial.unproven;
    const checked = new Set(bounds);
    for (const { value } of trial.conversions) {
      const sum = this.ranges.defs.get(value);
      if (sum?.kind !== "binary" || (sum.op !== "f64.add" && sum.op !== "f64.sub")) continue;
      for (const operand of [sum.lhs, sum.rhs])
        if (!this.ranges.rangeOf(operand) && this.fn.params.some((p) => p.value === operand)) checked.add(operand);
    }
    if (checked.size === bounds.length || checked.size > bounds.length + 2) return [];
    return [{ ...trial, unproven: { ...trial.unproven, bounds: [...checked] } }];
  }

  private tried(loops: readonly Candidate[], check: EmitCheck): readonly Trial[] {
    const ranges = this.rangesOf(
      withChecks(
        this.fn,
        loops.map((loop) => ({ ...loop, check })),
      ),
    );
    return loops.map((loop) => {
      const saved = savedConversions(loop.conversions, loop.unproven.counters.values(), ranges);
      return { ...loop, check, saved };
    });
  }

  private outermostIn(buffer: readonly IrInstr[], isInTry: boolean): readonly Candidate[] {
    return buffer.flatMap((instr) => {
      const candidate = isIrLoop(instr) ? this.candidateOf(instr, isInTry) : undefined;
      return candidate ? [candidate] : this.outermostInside(instr, isInTry);
    });
  }

  private outermostInside(instr: IrInstr, isInTry: boolean): readonly Candidate[] {
    const found: Candidate[] = [];
    forEachNestedBuffer(instr, (buffer) => {
      found.push(...this.outermostIn(buffer, isInTry || instr.kind === "try"));
    });
    return found;
  }

  private candidateOf(loop: IrLoop, isInTry: boolean): Candidate | undefined {
    const size = sizeOf(loop);
    if (!new CopyBudget().allows(size) || !this.examined.take(size)) return undefined;
    const contents: LoopContents = { loop, inside: instructionsOf(loop), written: slotsWrittenIn(loop) };
    const unproven = unprovenBoundsOf(contents, this.ranges);
    if (!unproven || this.isUsedOutside(contents, unproven)) return undefined;
    const conversions = conversionsFrom(unproven.counters.keys(), [...contents.inside]);
    if (conversions.length === 0) return undefined;
    const labels = labelsIn(contents);
    // A handler or a `finally` runs before the copy could hand a variable of its own on.
    const keepsShared = isInTry || leavesThroughFinally(contents, labels);
    return { loop, unproven, conversions, labels, isInTry, variables: this.variablesOf(contents, keepsShared) };
  }

  /** The slots of Numbers that `loop` writes, each with whether something reads it behind it. Those stay where `keepsShared`. */
  private variablesOf({ loop, inside, written }: LoopContents, keepsShared: boolean): ReadonlyMap<number, boolean> {
    const { isPlainSlot } = usersIn(this.fn);
    const plain = [...written].filter((slot) => isPlainSlot[slot]);
    const variables = plain.map((slot) => [slot, outlives(slot, loop, inside, this.fn, this.ssa)] as const);
    return new Map(variables.filter(([, isHandedBack]) => !(isHandedBack && keepsShared)));
  }

  /**
   * Whether code behind a loop uses a value from inside it, which only one of the copies would define: the condition
   * runs in any case, so that code may read what it computed. The computations of the bounds leave the loop.
   */
  private isUsedOutside({ inside }: LoopContents, { computations }: UnprovenBounds): boolean {
    const { users, isPassedOn } = usersIn(this.fn);
    const { sources } = readingOf(this.fn);
    const isRead = (value: IrValueId): boolean =>
      isPassedOn[value] === 1 || [...users.of(value)].some((user) => !inside.has(sources[user]!));
    const moved = new Set(computations);
    return [...inside].some((instr) => instr.result !== null && !moved.has(instr) && isRead(instr.result));
  }
}

/** Whether a jump out of a loop may pass a `finally` in it, which can still write a variable. */
function leavesThroughFinally({ inside }: LoopContents, labels: ReadonlySet<IrLabelId>): boolean {
  const isWayOut = (instr: IrInstr): boolean => instr.kind === "br.label" && !labels.has(instr.label);
  return [...inside].some(
    (instr) => instr.kind === "try" && instr.finallyBody !== undefined && [...instructionsOf(instr)].some(isWayOut),
  );
}

/** The labels that a loop sets. */
function labelsIn({ inside }: LoopContents): ReadonlySet<IrLabelId> {
  const setting = [...inside].filter(({ kind }) => kind !== "br.label");
  return new Set(setting.flatMap((instr) => labelOf(instr) ?? []));
}
