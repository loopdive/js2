// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Arithmetic on ranges of integers: shared by the proof on the source and the one on the IR (#8382, #8667). */

export interface IntegerRange {
  readonly min: number;
  readonly max: number;
}

/** Past the safe integers an f64 result is rounded, so the ends say nothing about what lies between them. */
function exactRange(min: number, max: number): IntegerRange | undefined {
  return Number.isSafeInteger(min) && Number.isSafeInteger(max) ? { min, max } : undefined;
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
