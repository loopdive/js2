// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The operations of the realm's BigInt arithmetic row (`js.object.bigint-arithmetic`), as the value of its
 * operation operand: named by the IR's legalization, which calls the row, and by the runtime body, which runs it.
 */
export const BIGINT_ARITHMETIC = Object.freeze({
  add: 0,
  subtract: 1,
  multiply: 2,
  divide: 3,
  remainder: 4,
  exponentiate: 5,
  shiftLeft: 6,
  shiftRight: 7,
  and: 8,
  or: 9,
  xor: 10,
} as const);
export type BigIntArithmetic = keyof typeof BIGINT_ARITHMETIC;

const DIVISION_BY_ZERO = { message: "Division by zero" };
const TOO_LARGE = { message: "Maximum BigInt size exceeded" };

/**
 * (#8377) The operations whose answer is null where the spec, or an engine at its limit of size, throws a RangeError,
 * each with V8's message, and the one it has instead for a negative right operand: the row has no way to throw, so its
 * caller does.
 */
export const BIGINT_ARITHMETIC_RANGE_ERRORS: Readonly<
  Partial<Record<BigIntArithmetic, { readonly message: string; readonly ofNegative?: string }>>
> = Object.freeze({
  divide: DIVISION_BY_ZERO,
  remainder: DIVISION_BY_ZERO,
  exponentiate: { ...TOO_LARGE, ofNegative: "Exponent must be positive" },
  shiftLeft: TOO_LARGE,
  shiftRight: TOO_LARGE,
});
