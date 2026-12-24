// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Arithmetic on ranges of integers: shared by the proof on the source and the one on the IR (#8382, #8667). */

import { fitsInt32 } from "./counter-bounds.js";

/** An infinite bound is on the side where the integers may be past the safe ones, and Infinity itself may be there. */
export interface IntegerRange {
  readonly min: number;
  readonly max: number;
  readonly orNaN?: never;
}

/** The integers from `min` to `max`, and NaN where it says so (#8964). NaN alone has no integer: `min` is above `max`. */
export type NumberRange = IntegerRange | { readonly min: number; readonly max: number; readonly orNaN: true };

export const ONLY_NAN: NumberRange = { min: Infinity, max: -Infinity, orNaN: true };

/** `range` where NaN is not in it. */
export function withoutNaN(range: NumberRange | null | undefined): IntegerRange | undefined {
  return range && !range.orNaN ? range : undefined;
}

/** The integers of `range`, if there are any, for a place where NaN has been ruled out. */
export function integersOf({ min, max }: NumberRange): IntegerRange | undefined {
  return min <= max ? { min, max } : undefined;
}

/** What an operator answers for the integers of its operands, and NaN where one of those can be NaN. */
export function keepingNaN(
  operands: readonly NumberRange[],
  answer: (...integers: IntegerRange[]) => IntegerRange | undefined,
): NumberRange | undefined {
  if (operands.every((operand) => !operand.orNaN)) return answer(...(operands as readonly IntegerRange[]));
  const integers = operands.flatMap((operand) => integersOf(operand) ?? []);
  if (integers.length < operands.length) return ONLY_NAN;
  const range = answer(...integers);
  return range && { ...range, orNaN: true };
}

/**
 * The integers from `min` to `max`. The arithmetic that computed a bound past the safe integers has rounded it. It may
 * have made a zero that is negative too, and a value of the range is not: adding 0 makes it positive.
 */
export function rangeBetween(min: number, max: number): IntegerRange {
  const { MIN_SAFE_INTEGER, MAX_SAFE_INTEGER } = Number;
  return {
    min: min < MIN_SAFE_INTEGER ? -Infinity : Math.min(min, MAX_SAFE_INTEGER) + 0,
    max: max > MAX_SAFE_INTEGER ? Infinity : Math.max(max, MIN_SAFE_INTEGER) + 0,
  };
}

export function addRanges(left: IntegerRange, right: IntegerRange): IntegerRange | undefined {
  if (canCancel(left, right)) return undefined;
  return rangeBetween(left.min + right.min, left.max + right.max);
}

export function subtractRanges(left: IntegerRange, right: IntegerRange): IntegerRange | undefined {
  return addRanges(left, { min: -right.max, max: -right.min });
}

export function multiplyRanges(left: IntegerRange, right: IntegerRange): IntegerRange | undefined {
  if (!safeRange(left) || !safeRange(right)) return undefined;
  const products = [left.min * right.min, left.min * right.max, left.max * right.min, left.max * right.max];
  return rangeBetween(Math.min(...products), Math.max(...products));
}

/** (#9076) `left << right` where the shift is known and loses no bit, so that it multiplies by a power of two. */
export function shiftRangesLeft(left: IntegerRange, { min: count, max }: IntegerRange): IntegerRange | undefined {
  if (count !== max || count < 0 || count > 31) return undefined;
  return int32Range(multiplyRanges(left, { min: 2 ** count, max: 2 ** count }));
}

/** Infinity and -Infinity can meet in the sum, which is NaN then. */
const canCancel = (left: IntegerRange, right: IntegerRange): boolean =>
  (left.max === Infinity && right.min === -Infinity) || (left.min === -Infinity && right.max === Infinity);

/** `range` when every integer in it is safe: f64 arithmetic that answers one of them has not rounded it. */
export function safeRange(range: IntegerRange | undefined): IntegerRange | undefined {
  return range && Number.isFinite(range.min) && Number.isFinite(range.max) ? range : undefined;
}

/** `range` when every integer in it is an int32. */
export function int32Range(range: IntegerRange | undefined): IntegerRange | undefined {
  return range && fitsInt32(range.min) && fitsInt32(range.max) ? range : undefined;
}

/** `range` when every integer in it is a uint32. */
export function uint32Range(range: IntegerRange | undefined): IntegerRange | undefined {
  return range && range.min >= 0 && range.max < 2 ** 32 ? range : undefined;
}

/** Every integer in `range` is an int32, or every one is a uint32: the low 32 bits of one tell it. */
export function isWordRange(range: IntegerRange | undefined): boolean {
  return int32Range(range) !== undefined || uint32Range(range) !== undefined;
}

/** The range of a value that is one of two. */
export function unionRange(left: IntegerRange, right: IntegerRange): IntegerRange;
export function unionRange(left: NumberRange, right: NumberRange): NumberRange;
export function unionRange(left: NumberRange, right: NumberRange): NumberRange {
  const range = { min: Math.min(left.min, right.min), max: Math.max(left.max, right.max) };
  return left.orNaN || right.orNaN ? { ...range, orNaN: true } : range;
}
