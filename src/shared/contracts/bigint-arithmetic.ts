// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The operations of the realm's BigInt arithmetic row (`js.object.bigint-arithmetic`), as the value of its
 * operation operand: named by the IR's legalization, which calls the row, and by the runtime body, which runs it.
 */
export const BIGINT_ARITHMETIC = Object.freeze({ add: 0, subtract: 1, multiply: 2 } as const);
export type BigIntArithmetic = keyof typeof BIGINT_ARITHMETIC;
