// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What stands between the counters of a loop and an int32 (#9659): in `for (let i = 0; i < n; i++) sum += list[i]`, any
 * number `n` may be the bound, so `i` has no end, and each read converts it.
 */
import { numberComparisonOf } from "../../shared/contracts/number-comparisons.js";
import { directUses, forEachInstrDeep, type IrInstr, type IrValueId } from "../core/nodes.js";
import { stateSlotsOf } from "./effects.js";
import { int32Range, uint32Range } from "./integer-range.js";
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

interface Conversion {
  readonly value: IrValueId;
  /** An index has to be an int32. A division and a bitwise operator take any 32 bits. */
  readonly isIndex: boolean;
}

/** More would seldom be a bound, and each of them runs also where the loop does not. */
const MAX_COMPUTATIONS = 8;

/** What `CheckedMagnitudes` follows from its operands. */
const SUMS: ReadonlySet<string> = new Set(["f64.add", "f64.sub", "f64.mul"]);

/** `undefined` for a loop that gains nothing from a check of its bounds. */
export function unprovenBoundsOf(loop: IrLoop, ranges: IntegerRanges): UnprovenBounds | undefined {
  const { defs } = ranges;
  const inside: IrInstr[] = [];
  const written = new Set<number>();
  forEachInstrDeep(loop, (instr) => {
    inside.push(instr);
    if (instr.kind === "slot.write") written.add(instr.slotIndex);
    for (const slot of stateSlotsOf(instr)) written.add(slot);
  });
  const isInside = new Set(inside);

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

  /** What limits `value` as soon as it has a limit itself: the parts of a sum or a product that no pass changes. */
  const steadyParts = (value: IrValueId): readonly IrValueId[] => {
    if (ranges.numbersOf(value)) return [];
    const steps = new Set<IrInstr>();
    if (isSteady(value, steps)) {
      for (const step of steps) computations.add(step);
      return [value];
    }
    const def = defs.get(value);
    return def?.kind === "binary" && SUMS.has(def.op) ? [def.lhs, def.rhs].flatMap(steadyParts) : [];
  };

  const bounds = new Set<IrValueId>();
  const counters = new Map<number, IrValueId>();
  for (const { slot, reads, bound } of inside.filter(isIrLoop).flatMap((inner) => unlimitedTestsOf(inner, ranges))) {
    const parts = written.has(slot) ? steadyParts(bound) : [];
    for (const part of parts) bounds.add(part);
    if (parts.length > 0) counters.set(slot, reads[0]!);
  }
  if (bounds.size === 0 || computations.size > MAX_COMPUTATIONS) return undefined;

  const counted = computedFrom(counters.keys(), inside);
  const conversions = inside.flatMap(conversionsIn).filter(({ value }) => counted.has(value));
  if (conversions.length === 0) return undefined;
  const steps = inside.filter((instr) => computations.has(instr));
  return { bounds: [...bounds], computations: steps, counters, conversions };
}

/** How many of the conversions start from an integer of 32 bits. None does as long as a counter is a Number. */
export function savedConversions({ counters, conversions }: UnprovenBounds, ranges: IntegerRanges): number {
  if (![...counters.values()].every((counter) => int32Range(ranges.rangeOf(counter)))) return 0;
  return conversions.filter(({ value, isIndex }) => {
    const range = ranges.rangeOf(value);
    return int32Range(range) || (!isIndex && uint32Range(range));
  }).length;
}

function conversionsIn(instr: IrInstr): Conversion[] {
  if (instr.kind === "binary" && instr.op.startsWith("js."))
    return [instr.lhs, instr.rhs].map((value) => ({ value, isIndex: false }));
  if (instr.kind !== "unary") return [];
  const isIndex = instr.op === "i32.trunc_sat_f64_s";
  return isIndex || instr.op === "i64.trunc_f64_s" ? [{ value: instr.rand, isIndex }] : [];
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
