// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export const MATH_EXTREMA_NAMES = Object.freeze(["min", "max"] as const);
export type MathExtrema = (typeof MATH_EXTREMA_NAMES)[number];
export const isMathExtrema = (name: string): name is MathExtrema =>
  (MATH_EXTREMA_NAMES as readonly string[]).includes(name);

/** The identity and the signed-zero/NaN-preserving step of the same ToNumber reduction. */
export function mathExtremaPlan(name: MathExtrema) {
  return { intrinsic: `math.${name}` as const, empty: name === "min" ? Infinity : -Infinity };
}

/** Fixed calls fold converted operands without altering the single-operand case. */
export function foldMathExtrema<T>(operands: readonly T[], step: (left: T, right: T) => T, empty: () => T): T {
  return operands.length === 0 ? empty() : operands.reduce(step);
}
