// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export const MATH_EXTREMA_NAMES = Object.freeze(["min", "max"] as const);
export type MathExtrema = (typeof MATH_EXTREMA_NAMES)[number];

/** The identity and the signed-zero/NaN-preserving step of the same ToNumber reduction. */
export function mathExtremaPlan(name: MathExtrema) {
  return { intrinsic: `math.${name}` as const, empty: name === "min" ? Infinity : -Infinity };
}

/** The variadic method (`Math.min`, `Math.max`) whose intrinsic this is; `undefined` for a fixed-arity method's. */
export const mathExtremaOf = (intrinsic: string): MathExtrema | undefined =>
  MATH_EXTREMA_NAMES.find((name) => mathExtremaPlan(name).intrinsic === intrinsic);

/** Fixed calls fold converted operands without altering the single-operand case. */
export function foldMathExtrema<T>(operands: readonly T[], step: (left: T, right: T) => T, empty: () => T): T {
  return operands.length === 0 ? empty() : operands.reduce(step);
}
