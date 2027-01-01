// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the counters of a loop would need for an end (#9659): in `for (let i = 0; i < n; i++) sum += list[i]`, any number
 * `n` may be the bound, so `i` has none, and each read converts it.
 */
import { directUses, type IrInstr, type IrInstrSlotRead, type IrValueId } from "../core/nodes.js";
import { int32Range } from "./integer-range.js";
import { midpointOf } from "./midpoints.js";
import { isIrLoop, type IrLoop } from "./slot-ssa.js";
import { slotTestsOf } from "./slot-tests.js";
import type { IntegerRanges } from "./value-ranges.js";

/** A loop with all instructions in it, itself included, and the slots that they write. */
export interface LoopContents {
  readonly loop: IrLoop;
  readonly inside: ReadonlySet<IrInstr>;
  readonly written: ReadonlySet<number>;
}

export interface UnprovenBounds {
  /** What limits the counters of the loop, and of those in it: numbers without a limit that no pass changes. */
  readonly bounds: readonly IrValueId[];
  /** The instructions of the loop that compute `bounds`, in their order. They do the same in front of it. */
  readonly computations: readonly IrInstr[];
  /** The slots of the counters, each with a read of it at such a comparison. */
  readonly counters: ReadonlyMap<number, IrValueId>;
  /** Whether the counters limit each other, and are checked themselves in front of the loop. */
  readonly isSearch?: true;
}

/** More would seldom be a bound, and each of them runs also where the loop does not. */
const MAX_COMPUTATIONS = 8;

/** What has a limit as soon as both operands have one, by `CheckedMagnitudes`. */
export const LIMITED_BY_OPERANDS: ReadonlySet<string> = new Set(["f64.add", "f64.sub", "f64.mul"]);

/** `undefined` for a loop without a number that a check could ask for. */
export function unprovenBoundsOf(contents: LoopContents, ranges: IntegerRanges): UnprovenBounds | undefined {
  const { inside, written } = contents;
  const steady = new SteadyValues(contents, ranges.defs);
  const counters = new Map<number, IrValueId>();
  const bounds = new Set<IrValueId>();
  let steps: ReadonlySet<IrInstr> = new Set();
  // The loops around come first, so that `counters` has theirs when a bound asks for it.
  for (const { slot, reads, bound } of [...inside].filter(isIrLoop).flatMap((loop) => unlimitedTestsOf(loop, ranges))) {
    const limits = written.has(slot) ? limitsOf(bound, steady, counters, ranges) : undefined;
    if (!limits) continue;
    const allSteps = new Set([...steps, ...steady.stepsTo(limits)]);
    if (allSteps.size > MAX_COMPUTATIONS) continue;
    steps = allSteps;
    for (const limit of limits) bounds.add(limit);
    counters.set(slot, reads[0]!);
  }
  if (bounds.size === 0) return undefined;
  return {
    bounds: [...bounds],
    computations: [...inside].filter((instr) => steps.has(instr)),
    counters,
  };
}

/**
 * (#10912) The ends of a binary search, whose middle is between them: as soon as both are indexes in front of the loop, all
 * that it computes from them is one.
 */
export function unprovenEndsOf({ inside, written }: LoopContents, ranges: IntegerRanges): UnprovenBounds | undefined {
  for (const { result } of inside) {
    const ends = result === null ? undefined : midpointOf(result, ranges.defs, ranges.reaching);
    if (!ends || int32Range(ranges.rangeOf(result!))) continue;
    const reads = [ends.low, ends.high].map((end) => ranges.defs.get(end));
    if (!reads.every((read) => read?.kind === "slot.read" && written.has(read.slotIndex))) continue;
    const counters = new Map((reads as IrInstrSlotRead[]).map(({ slotIndex, result }) => [slotIndex, result!]));
    return { bounds: [], computations: [], counters, isSearch: true };
  }
  return undefined;
}

/**
 * What limits `bound` as soon as it has a limit itself: the operands of a sum or a product that no pass changes. Nothing
 * for one with an operand that stays without a limit.
 */
function limitsOf(
  bound: IrValueId,
  steady: SteadyValues,
  counters: ReadonlyMap<number, IrValueId>,
  ranges: IntegerRanges,
): ReadonlySet<IrValueId> | undefined {
  const limits = new Set<IrValueId>();
  const operands = new Set([bound]);
  for (const value of operands) {
    if (ranges.numbersOf(value)) continue;
    const def = ranges.defs.get(value);
    if (steady.has(value)) limits.add(value);
    else if (def?.kind === "binary" && LIMITED_BY_OPERANDS.has(def.op)) operands.add(def.lhs).add(def.rhs);
    else if (def?.kind !== "slot.read" || !counters.has(def.slotIndex)) return undefined;
  }
  return limits;
}

/** The Numbers that each pass of a loop computes anew, or finds in front of it, and that are the same in all passes. */
class SteadyValues {
  private readonly known = new Map<IrValueId, boolean>();

  constructor(
    private readonly loop: LoopContents,
    private readonly defs: IntegerRanges["defs"],
  ) {}

  has(value: IrValueId): boolean {
    let answer = this.known.get(value);
    if (answer === undefined) this.known.set(value, (answer = this.isSteady(value)));
    return answer;
  }

  /** What computes `values` in the loop. */
  stepsTo(values: Iterable<IrValueId>): ReadonlySet<IrInstr> {
    const steps = new Set<IrInstr>();
    const operands = new Set(values);
    for (const value of operands) {
      const def = this.defs.get(value);
      if (!def || !this.loop.inside.has(def)) continue;
      steps.add(def);
      for (const operand of directUses(def)) operands.add(operand);
    }
    return steps;
  }

  private isSteady(value: IrValueId): boolean {
    const def = this.defs.get(value);
    if (!def || !this.loop.inside.has(def) || def.kind === "const") return true;
    if (def.kind === "slot.read") return !this.loop.written.has(def.slotIndex);
    const isComputed = (def.kind === "unary" || def.kind === "binary") && def.op.startsWith("f64.");
    return isComputed && directUses(def).every((operand) => this.has(operand));
  }
}

/**
 * The comparisons that hold in each pass of `loop` of a counter that is no int32 with a number without a limit. A counter
 * that may be a fraction stays one behind any check.
 */
function unlimitedTestsOf(loop: IrLoop, ranges: IntegerRanges) {
  if (loop.kind === "while.loop" && loop.postCond) return [];
  return slotTestsOf(loop.condValue, true, ranges.defs).filter(({ relation, reads, bound }) => {
    const counter = ranges.rangeOf(reads[0]!);
    const isLimit = relation !== "eq" && relation !== "ne" && !ranges.numbersOf(bound);
    return isLimit && counter !== undefined && !int32Range(counter);
  });
}
