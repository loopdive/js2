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
import { isIrLoop, slotSsaOf, type IrLoop, type SlotSsa, unguarded } from "../analysis/slot-ssa.js";
import { stringFillOf } from "../analysis/string-fill.js";
import {
  LIMITED_BY_OPERANDS,
  unprovenBoundsOf,
  type LoopContents,
  type UnprovenBounds,
} from "../analysis/unproven-bounds.js";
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

/** How many parameters a check asks for beside the bounds. Each takes time in front of the loop. */
const MAX_PARAMETERS = 2;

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

/** `trials`, each replaced by the one of `others` for the same loop where that saves more. */
function moreSaving(trials: readonly Trial[], others: readonly Trial[]): readonly Trial[] {
  const byLoop = new Map(others.map((other) => [other.loop, other]));
  return trials.map((trial) => {
    const other = byLoop.get(trial.loop);
    return other && other.saved > trial.saved ? other : trial;
  });
}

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
   * Each of `loops` with the check that saves more, and on a tie with the one that holds more often. What the bounds
   * alone leave is tried with parameters too. A loop whose check fails has no integers at all, so one that has some
   * already is not asked for small sizes as well.
   */
  private best(loops: readonly Candidate[]): readonly Trial[] {
    const finite = this.tried(loops, areFinite);
    if (finite.every(isServed)) return finite;
    const byBounds = moreSaving(finite, this.tried(loops, areWhole));
    const unserved = byBounds.filter((trial) => !isServed(trial));
    const byOffsets = moreSaving(byBounds, this.triedWith(unserved, this.offsetsIn, areWords));
    const unsaved = byOffsets.filter(({ saved }) => saved === 0);
    return moreSaving(byOffsets, this.triedWith(unsaved, this.factorsIn, areWhole));
  }

  /** For (offset + i) & mask, checking i alone leaves a ToInt32 in every pass. */
  private readonly offsetsIn = (index: IrValueId): readonly IrValueId[] => {
    const sum = this.ranges.defs.get(index);
    return sum?.kind === "binary" && (sum.op === "f64.add" || sum.op === "f64.sub") ? [sum.lhs, sum.rhs] : [];
  };

  /** For y * n + x with y below n - 1, checking that bound says nothing of n. */
  private readonly factorsIn = (index: IrValueId): readonly IrValueId[] => {
    const operands = new Set([this.throughSlot(index)]);
    for (const value of operands) {
      const def = this.ranges.rangeOf(value) ? undefined : this.ranges.defs.get(value);
      if (def?.kind === "binary" && LIMITED_BY_OPERANDS.has(def.op))
        operands.add(this.throughSlot(def.lhs)).add(this.throughSlot(def.rhs));
    }
    return [...operands];
  };

  /** Those of `loops` where `check` can also ask for parameters among the `operandsIn` an index: no code has to move for them. */
  private triedWith(
    loops: readonly Candidate[],
    operandsIn: (index: IrValueId) => readonly IrValueId[],
    check: EmitCheck,
  ): readonly Trial[] {
    const extended = loops.flatMap((loop) => {
      const { bounds } = loop.unproven;
      const operands = loop.conversions.flatMap(({ value }) => operandsIn(value));
      const added = operands.filter((value) => this.isUnlimitedParameter(value));
      const checked = [...new Set([...bounds, ...added])];
      const isWorthIt = checked.length > bounds.length && checked.length <= bounds.length + MAX_PARAMETERS;
      return isWorthIt ? [{ ...loop, unproven: { ...loop.unproven, bounds: checked } }] : [];
    });
    return extended.length > 0 ? this.tried(extended, check) : [];
  }

  private isUnlimitedParameter(value: IrValueId): boolean {
    return !this.ranges.rangeOf(value) && this.fn.params.some((param) => param.value === value);
  }

  /** What `value` is a copy of, by way of a variable that has one definition here. */
  private throughSlot(value: IrValueId): IrValueId {
    const seen = this.ssa.reaching.get(value);
    const source = seen && unguarded(seen);
    return source?.kind === "write" ? this.throughSlot(source.write.value) : value;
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
