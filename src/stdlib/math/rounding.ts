// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { MathLibraryFunction } from "./index.js";
import { F64_SIGNIFICAND } from "./words.js";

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

/**
 * Math.f16round (§21.3.2.17) — a binary16 value has 10 fraction bits above its unit 2^e, and 2^-14 is the least unit.
 * The doubles around 2^(e+42) are 2^(e-10) apart, so adding that power and taking it away again rounds once, ties to
 * even. 65520 is halfway between the largest binary16 value, whose fraction is odd, and the next power of two.
 */
const F16ROUND_SOURCE = `
export function Math_f16round(x: number): number {
  if (x !== x || x === 0) return x;
  let magnitude: number = Math.abs(x);
  if (magnitude >= 65520) return x < 0 ? -1 / 0 : 1 / 0;
  let unit: number = magnitude / __f64_significand(magnitude);
  if (unit < 0.00006103515625) unit = 0.00006103515625;
  let shift: number = unit * 4398046511104;
  let rounded: number = magnitude + shift - shift;
  return x < 0 ? -rounded : rounded;
}
`;

export const MATH_F16ROUND: MathLibraryFunction = {
  name: "Math_f16round",
  arity: 1,
  callees: [F64_SIGNIFICAND],
  source: F16ROUND_SOURCE,
};
export const MATH_ROUND: MathLibraryFunction = { name: "Math_round", arity: 1, callees: [], source: ROUND_SOURCE };
export const MATH_SIGN: MathLibraryFunction = { name: "Math_sign", arity: 1, callees: [], source: SIGN_SOURCE };
