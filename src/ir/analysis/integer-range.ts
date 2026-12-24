// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Arithmetic on ranges of integers: shared by the proof on the source and the one on the IR (#8382, #8667). */

import { fitsInt32 } from "./counter-bounds.js";

export interface IntegerRange {
  readonly min: number;
  readonly max: number;
}

/**
 * The integers from `min` to `max`, as long as they are safe. Past those an f64 result is rounded, and i32 arithmetic,
 * which keeps the value modulo 2^32, would no longer agree with it (`int32ExactRange`). The arithmetic that computed a
 * bound may have made a zero of it that is negative, and a value of the range is not: adding 0 makes it positive.
 */
export function exactRange(min: number, max: number): IntegerRange | undefined {
  return Number.isSafeInteger(min) && Number.isSafeInteger(max) ? { min: min + 0, max: max + 0 } : undefined;
}

export function addRanges(left: IntegerRange, right: IntegerRange): IntegerRange | undefined {
  return exactRange(left.min + right.min, left.max + right.max);
}

export function subtractRanges(left: IntegerRange, right: IntegerRange): IntegerRange | undefined {
  return exactRange(left.min - right.max, left.max - right.min);
}

export function multiplyRanges(left: IntegerRange, right: IntegerRange): IntegerRange | undefined {
  const products = [left.min * right.min, left.min * right.max, left.max * right.min, left.max * right.max];
  return exactRange(Math.min(...products), Math.max(...products));
}

/** `range` when every integer in it is an int32. */
export function int32Range(range: IntegerRange | undefined): IntegerRange | undefined {
  return range && fitsInt32(range.min) && fitsInt32(range.max) ? range : undefined;
}

/** `range` when every integer in it is a uint32. */
export function uint32Range(range: IntegerRange | undefined): IntegerRange | undefined {
  return range && range.min >= 0 && range.max < 2 ** 32 ? range : undefined;
}

/** The range of a value that is one of two. */
export function unionRange(left: IntegerRange, right: IntegerRange): IntegerRange {
  return { min: Math.min(left.min, right.min), max: Math.max(left.max, right.max) };
}
