// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The algorithm in this file is ported from Arm's optimized-routines v24.05
// (math/pow.c), which carries this notice:
//
// Copyright (c) 2018-2020, Arm Limited.
// SPDX-License-Identifier: MIT OR Apache-2.0 WITH LLVM-exception
import type { MathLibraryFunction } from "./index.js";
import { EXP_STEPS_OFFSET, POW_TABLE } from "./pow-table.js";
import { storageAccessor } from "./storage.js";
import { F64_HIGH_26, F64_HIGH_PART, F64_HIGH_WORD, F64_SCALE } from "./words.js";
import type { MathGlobal } from "../../wasm/physical/math-storage.js";
import {
  buildPowIntervalEntryBody,
  buildPowOctaveBody,
  buildPowReducedBody,
  buildPowScaleBody,
  buildPowStepEntryBody,
} from "../../wasm/physical/pow-steps.js";

const TABLE: MathGlobal = { name: "__math_pow_table", kind: "table", values: POW_TABLE };

const intervalEntry = (name: string, offset: number): MathLibraryFunction =>
  storageAccessor(name, 1, [TABLE], buildPowIntervalEntryBody(offset));
const stepEntry = (name: string, offset: number): MathLibraryFunction =>
  storageAccessor(name, 1, [TABLE], buildPowStepEntryBody(EXP_STEPS_OFFSET + offset));

/** The steps on bits, in library order; `pow-steps.ts` says what each answers. */
export const POW_STEPS: readonly MathLibraryFunction[] = [
  { name: "__math_pow_octave", arity: 1, callees: [], build: buildPowOctaveBody },
  { name: "__math_pow_reduced", arity: 1, callees: [], build: buildPowReducedBody },
  intervalEntry("__math_pow_inverse", 0),
  intervalEntry("__math_pow_log", 1),
  intervalEntry("__math_pow_log_rest", 2),
  stepEntry("__math_pow_step", 0),
  stepEntry("__math_pow_step_error", 1),
  { name: "__math_pow_scale", arity: 2, callees: [], build: buildPowScaleBody },
];

/**
 * pow(x, y) = exp(y * log|x|), signed for a negative x and an odd integer y.
 *
 *   1. log|x| = hi + lo to about 68 bits: |x| = 2^k * z with z in one of 128
 *      intervals of [0.7057, 1.4115), whose centre c has 1/c and log(c) in the
 *      table, then a polynomial in r = z/c - 1.
 *   2. y * log|x| = p_h + p_l, with both factors split so that the leading
 *      product is exact.
 *   3. exp(p_h + p_l) = 2^(n/128) * exp(r), the power of two from the table.
 *
 * `parity` is 0 when x is negative and y is not an integer (the result is NaN
 * unless x is -0 or -Infinity), 1 when x is negative and y is an odd integer
 * (the result is negated), 2 otherwise. A y of 2^53 or more is an even integer.
 *
 * The exponents 0, 1, -1 and 0.5 have direct answers; `x + 0` makes a -0
 * positive. A positive normal x and a |y| below 2^63 skip every special case at once.
 *
 * Where |y| >= 2^63 the result overflows when |x| - 1 and y have the same sign
 * and underflows otherwise.
 *
 * z_h is z rounded to a multiple of 2^-21 or 2^-20. Above 1 the reference
 * rounds to nearest where this adds half as much; both leave r_h exact.
 *
 * The reference scales a subnormal result with one rounding, `__f64_scale` with
 * a second one. That stays within one ulp and leaves an exact result exact.
 */
const POW_SOURCE = `
export function Math_pow(x: number, y: number): number {
  if (y === 2) return x * x;
  let ax: number = x;
  let ay: number = Math.abs(y);
  if (ay <= 1) {
    if (y === 0) return 1;
    if (y === 1) return x;
    if (y === -1) return 1 / x;
    if (y === 0.5 && x >= 0) return Math.sqrt(x + 0);
  }
  let sign: number = 1;
  let k: number = 0;
  if (!(x >= 2.2250738585072014e-308 && x <= 1.7976931348623157e308 && ay < 9223372036854775808)) {
    if (x !== x || y !== y) return 0 / 0;
    ax = Math.abs(x);
    if (ay > 1.7976931348623157e308) {
      if (ax === 1) return 0 / 0;
      if (ax > 1) return y > 0 ? ay : 0;
      return y < 0 ? ay : 0;
    }
    let parity: number = 2;
    if (__f64_hi(x) < 0 && ay < 9007199254740992) {
      parity = ay !== Math.trunc(ay) ? 0 : 2 - (ay - 2 * Math.floor(ay / 2));
    }
    if (parity === 1) sign = -1;
    if (ax === 0 || ax > 1.7976931348623157e308) return sign * (y < 0 ? 1 / ax : ax);
    if (parity === 0) return 0 / 0;
    if (ay >= 9223372036854775808) return ax === 1 ? 1 : (ax - 1) * y > 0 ? 1 / 0 : 0;
    if (ax < 2.2250738585072014e-308) {
      ax = ax * 4503599627370496;
      k = -52;
    }
  }
  k = k + __math_pow_octave(ax);
  let z: number = __math_pow_reduced(ax);
  let inverse: number = __math_pow_inverse(ax);
  let z_h: number = __f64_high_part(z + 2.384185791015625e-7);
  let r_h: number = z_h * inverse - 1;
  let r_l: number = (z - z_h) * inverse;
  let r: number = r_h + r_l;
  let t1: number = k * 0.6931471805598903 + __math_pow_log(ax);
  let t2: number = t1 + r;
  let ar: number = -0.5 * r;
  let ar2: number = r * ar;
  let ar_h: number = -0.5 * r_h;
  let ar2_h: number = r_h * ar_h;
  let hi: number = t2 + ar2_h;
  let lo: number = k * 5.497923018708371e-14 + __math_pow_log_rest(ax) + (t1 - t2 + r) + r_l * (ar + ar_h) + (t2 - hi + ar2_h) + r * ar2 * (-0.6666666666666679 + r * 0.5000000000000007 + ar2 * (0.7999999995323976 + r * -0.6666666663487739 + ar2 * (-1.142909628459501 + r * 1.0000415263675542)));
  let l: number = hi + lo;
  let l_h: number = __f64_high_26(l);
  let l_l: number = l - l_h + (hi - l + lo);
  let y_h: number = __f64_high_26(y);
  let p_h: number = y_h * l_h;
  let p_l: number = (y - y_h) * l_h + y * l_l;
  if (p_h >= 710) return sign / 0;
  if (p_h <= -746) return sign * 0;
  let shifted: number = p_h * 184.6649652337873 + 6755399441055744;
  let n: number = shifted - 6755399441055744;
  r = p_h + n * -0.005415212348111709 + n * -1.2864023111638346e-14 + p_l;
  let step: number = __math_pow_step(shifted);
  t2 = r * r;
  t1 = __math_pow_step_error(shifted) + r + t2 * (0.49999999999996786 + r * 0.16666666666665886) + t2 * t2 * (0.0416666808410674 + r * 0.008333335853059549);
  z = sign * (step + step * t1);
  if (Math.abs(p_h) < 708) return __math_pow_scale(z, shifted);
  return __f64_scale(z, Math.floor(n * 0.0078125));
}
`;

export const MATH_POW: MathLibraryFunction = {
  name: "Math_pow",
  arity: 2,
  callees: [F64_HIGH_WORD, F64_HIGH_PART, F64_HIGH_26, F64_SCALE, ...POW_STEPS],
  source: POW_SOURCE,
};
