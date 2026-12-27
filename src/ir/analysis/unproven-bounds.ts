// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What stands between the counters of a loop and an int32 (#9659): in `for (let i = 0; i < n; i++) sum += list[i]`, any
 * number `n` may be the bound, so `i` has no end, and each read converts it.
 */
import { numberComparisonOf } from "../../shared/contracts/number-comparisons.js";
import { directUses, type IrInstr, type IrInstrUnary, type IrValueId } from "../core/nodes.js";
import { effectsOf } from "./effects.js";
import { int32Range, safeRange } from "./integer-range.js";
import { instructionsOf } from "./loop-constants.js";
import { isIrLoop, type IrLoop } from "./slot-ssa.js";
import { slotTestsOf } from "./slot-tests.js";
import type { IntegerRanges } from "./value-ranges.js";

export interface UnprovenBounds {
  /** What limits the counters of the loop, and of those in it: numbers without a limit that no pass changes. */
  readonly bounds: readonly IrValueId[];
  /** The instructions of the loop that compute `bounds`, in their order. They do the same in front of it. */
  readonly computations: readonly IrInstr[];
  /** The slots of the counters, each with a read of it at such a comparison. */
  readonly counters: ReadonlyMap<number, IrValueId>;
  /** What the loop makes integers of that is computed from the counters. */
  readonly conversions: readonly Conversion[];
}

/** A Number that an instruction makes an integer of, and what a range has to be that saves this. */
interface Conversion {
  readonly value: IrValueId;
  readonly fits: typeof int32Range;
}

/** More would seldom be a bound, and each of them runs also where the loop does not. */
const MAX_COMPUTATIONS = 8;

const INTEGER_OF_NUMBER: ReadonlySet<string> = new Set(["i32.trunc_sat_f64_s", "i64.trunc_f64_s"]);

/** What `CheckedMagnitudes` follows from its operands. */
const SUMS: ReadonlySet<string> = new Set(["f64.add", "f64.sub", "f64.mul"]);

/** `undefined` for a loop that gains nothing from a check of its bounds. */
export function unprovenBoundsOf(loop: IrLoop, ranges: IntegerRanges): UnprovenBounds | undefined {
  const { defs } = ranges;
  const isInside = instructionsOf(loop);
  const inside = [...isInside];
  const written = effectsOf(loop).writeSlots;

  const computations = new Set<IrInstr>();
  /** Whether each pass computes the same `value`. Then `steps` gets what computes it. */
  const isSteady = (value: IrValueId, steps: Set<IrInstr>): boolean => {
    const def = defs.get(value);
    if (!def || !isInside.has(def) || computations.has(def)) return true;
    steps.add(def);
    if (def.kind === "slot.read") return !written.has(def.slotIndex);
    if (def.kind === "unary") return def.op.startsWith("f64.") && isSteady(def.rand, steps);
    if (def.kind === "binary") return def.op.startsWith("f64.") && isSteady(def.lhs, steps) && isSteady(def.rhs, steps);
    return def.kind === "const";
  };

  const counters = new Map<number, IrValueId>();
  /**
   * What limits `value` as soon as it has a limit itself: the parts of a sum or a product that no pass changes. Nothing
   * for one with a part that stays without a limit.
   */
  const steadyParts = (value: IrValueId): readonly IrValueId[] | undefined => {
    if (ranges.numbersOf(value)) return [];
    const steps = new Set<IrInstr>();
    if (isSteady(value, steps)) {
      for (const step of steps) computations.add(step);
      return [value];
    }
    const def = defs.get(value);
    if (def?.kind === "slot.read") return counters.has(def.slotIndex) ? [] : undefined;
    if (def?.kind !== "binary" || !SUMS.has(def.op)) return undefined;
    const [left, right] = [steadyParts(def.lhs), steadyParts(def.rhs)];
    return left && right && [...left, ...right];
  };

  const bounds = new Set<IrValueId>();
  // The loops around come first, so that `counters` has theirs when a bound asks for it.
  for (const { slot, reads, bound } of inside.filter(isIrLoop).flatMap((inner) => unlimitedTestsOf(inner, ranges))) {
    const parts = written.has(slot) ? steadyParts(bound) : undefined;
    if (!parts) continue;
    for (const part of parts) bounds.add(part);
    counters.set(slot, reads[0]!);
  }
  if (bounds.size === 0 || computations.size > MAX_COMPUTATIONS) return undefined;

  const counted = computedFrom(counters.keys(), inside);
  const conversions = conversionsIn(inside).filter(({ value }) => counted.has(value));
  if (conversions.length === 0) return undefined;
  const steps = inside.filter((instr) => computations.has(instr));
  return { bounds: [...bounds], computations: steps, counters, conversions };
}

/** How many of the conversions start from an integer. None does as long as a counter is a Number. */
export function savedConversions({ counters, conversions }: UnprovenBounds, ranges: IntegerRanges): number {
  if (![...counters.values()].every((counter) => int32Range(ranges.rangeOf(counter)))) return 0;
  return conversions.filter(({ value, fits }) => fits(ranges.rangeOf(value))).length;
}

/**
 * What `instrs` make integers of: an index, or the operands of an operator on 32 bits. An index past int32 is computed as
 * an i64 (`wide-values.ts`), which is as fast. One that is converted back is compared with the Number it was made of, as
 * for an array of unknown kind: only an int32 passes that test unseen.
 */
function conversionsIn(instrs: readonly IrInstr[]): readonly Conversion[] {
  const isUnary = (instr: IrInstr): instr is IrInstrUnary => instr.kind === "unary";
  const convertedBack = new Set(
    instrs.filter(isUnary).flatMap(({ op, rand }) => (op === "f64.convert_i32_s" ? [rand] : [])),
  );
  return instrs.flatMap((instr): readonly Conversion[] => {
    if (instr.kind === "binary" && instr.op.startsWith("js."))
      return [instr.lhs, instr.rhs].map((value) => ({ value, fits: safeRange }));
    if (instr.kind !== "unary" || !INTEGER_OF_NUMBER.has(instr.op)) return [];
    return [{ value: instr.rand, fits: convertedBack.has(instr.result!) ? int32Range : safeRange }];
  });
}

/** The values of `instrs` that arithmetic makes of what `slots` hold, also by way of other slots. */
function computedFrom(slots: Iterable<number>, instrs: readonly IrInstr[]): ReadonlySet<IrValueId> {
  const values = new Set<IrValueId>();
  const holders = new Set(slots);
  for (let size = -1; size !== values.size + holders.size; ) {
    size = values.size + holders.size;
    for (const instr of instrs) {
      if (instr.kind === "slot.write") {
        if (values.has(instr.value)) holders.add(instr.slotIndex);
      } else if (
        (instr.kind === "slot.read" && holders.has(instr.slotIndex)) ||
        ((instr.kind === "unary" || instr.kind === "binary") && directUses(instr).some((use) => values.has(use)))
      )
        values.add(instr.result!);
    }
  }
  return values;
}

/**
 * The comparisons that hold in each pass of `loop` of a counter that is no int32 with a number without a limit. A counter
 * that may be a fraction stays one behind any check.
 */
function unlimitedTestsOf(loop: IrLoop, ranges: IntegerRanges) {
  if (loop.kind === "while.loop" && loop.postCond) return [];
  return slotTestsOf(loop.condValue, true, ranges.defs).filter(({ comparison, power, relation, reads, bound }) => {
    const def = ranges.defs.get(comparison);
    const comparesNumbers = def?.kind === "binary" && numberComparisonOf(def.op)?.operands === "f64";
    if (!comparesNumbers || power !== 1 || relation === "eq" || relation === "ne") return false;
    const counter = ranges.rangeOf(reads[0]!);
    return !ranges.numbersOf(bound) && counter !== undefined && !int32Range(counter);
  });
}
