// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { MathLibraryFunction } from "./index.js";

/**
 * Math.round — floor/fraction/ceil implements ties toward +Infinity without
 * perturbing large integral f64 values. The explicit zero arm preserves -0
 * for x === -0 and every x in [-0.5, 0). NaN follows the same floor path as
 * the direct emitter so its payload behavior remains identical.
 */
const ROUND_SOURCE = `
export function Math_round(x: number): number {
  let floorValue: number = Math.floor(x);
  let fraction: number = x - floorValue;
  let result: number = fraction >= 0.5 ? Math.ceil(x) : floorValue;
  if (result === 0) {
    if (x === 0) return x;
    return x < 0 ? -0 : 0;
  }
  return result;
}
`;

/**
 * Math.sign — preserve signed zero, canonicalize NaN like the direct emitter,
 * and otherwise return the exact sign unit. Folding or evaluating `0 / 0` may
 * choose either NaN sign, so `Math.abs` forces the positive canonical sign
 * inside the provider. The argument is evaluated once by the ordinary call
 * boundary.
 */
const SIGN_SOURCE = `
export function Math_sign(x: number): number {
  if (x !== x) return Math.abs(0 / 0);
  if (x === 0) return x;
  return x < 0 ? -1 : 1;
}
`;

export const MATH_ROUND: MathLibraryFunction = { name: "Math_round", arity: 1, callees: [], source: ROUND_SOURCE };
export const MATH_SIGN: MathLibraryFunction = { name: "Math_sign", arity: 1, callees: [], source: SIGN_SOURCE };
