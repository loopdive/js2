// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Arithmetic on ranges of integers: shared by the proof on the source and the one on the IR (#8382, #8667). */

import { fitsInt32 } from "./counter-bounds.js";

/** An infinite bound is on the side where the integers may be past the safe ones, and Infinity itself may be there. */
export interface IntegerRange {
  readonly min: number;
  readonly max: number;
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
export function unionRange(left: IntegerRange, right: IntegerRange): IntegerRange {
  return { min: Math.min(left.min, right.min), max: Math.max(left.max, right.max) };
}
