// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The algorithm in this file is ported from V8's src/base/ieee754.cc, which
// carries these notices:
//
// The following is adapted from fdlibm (http://www.netlib.org/fdlibm).
//
// ====================================================
// Copyright (C) 1993-2004 by Sun Microsystems, Inc. All rights reserved.
//
// Developed at SunSoft, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this
// software is freely granted, provided that this notice
// is preserved.
// ====================================================
//
// The original source code covered by the above license above has been
// modified significantly by Google Inc.
// Copyright 2016 the V8 project authors. All rights reserved.
//
// V8's licence text is in THIRD_PARTY_NOTICES.md at the repository root.
import type { MathLibraryFunction } from "./index.js";
import { F64_FROM_WORDS, F64_HIGH_WORD, F64_LOW_WORD } from "./words.js";

/**
 * pow(x, y) = 2^(y * log2|x|), signed for a negative x and an odd integer y.
 *
 *   1. log2|x| = t1 + t2 to about 70 bits: |x| = 2^n * m with m near 1 or 1.5,
 *      then a series in s = (m - bp) / (m + bp). Where |y| >= 2^31 the result
 *      is finite only for |x| within 2^-20 of 1, and a cubic in |x| - 1 does.
 *   2. y * log2|x| = p_h + p_l, with y split at its low word so that the
 *      leading product is exact.
 *   3. 2^(p_h + p_l) = 2^n * exp(the fraction), as in `Math_exp`.
 *
 * The reference tests high words; each test here is the same comparison
 * against the double with that high word and a zero low word. A value "with
 * its low word cleared" is `__f64_from_words(__f64_hi(v), 0)`.
 *
 * `parity` folds the reference's sign test and its `yisint`: 0 when x is
 * negative and y is not an integer (the result is NaN unless x is -0 or
 * -Infinity), 1 when x is negative and y is an odd integer (the result is
 * negated), 2 otherwise. A y of 2^53 or more is an even integer.
 *
 * Where |y| is huge and |x| is not near 1, the result overflows when |x| - 1
 * and y have the same sign and underflows otherwise.
 *
 * In step 3 the reference divides by `(t1 - 2) - (w + z * w)`, where fdlibm
 * computes `(z * t1) / (t1 - 2) - (w + z * w)`. The two differ by one ulp on
 * about 3 % of inputs; node 22 returns the reference's value, so this does.
 *
 * The reference scales a subnormal result with scalbn, whose own underflow
 * branch needs an exponent field of -54 or less; the field is at least
 * 1022 - 1075 here, so only its `* 2^-54` step is reproduced.
 */
const POW_SOURCE = `
export function Math_pow(x: number, y: number): number {
  if (y === 0) return 1;
  if (x !== x || y !== y) return 0 / 0;
  let ax: number = Math.abs(x);
  let ay: number = Math.abs(y);
  let parity: number = 2;
  if (__f64_hi(x) < 0 && ay < 9007199254740992) {
    parity = ay !== Math.trunc(ay) ? 0 : 2 - (ay - 2 * Math.floor(ay / 2));
  }
  if (ay > 1.7976931348623157e308) {
    if (ax === 1) return 0 / 0;
    if (ax > 1) return y > 0 ? ay : 0;
    return y < 0 ? ay : 0;
  }
  if (y === 1) return x;
  if (y === -1) return 1 / x;
  if (y === 2) return x * x;
  if (y === 0.5 && parity === 2) return Math.sqrt(x);
  let sign: number = parity === 1 ? -1 : 1;
  if (ax === 0 || ax === 1 || ax > 1.7976931348623157e308) {
    if (parity === 0 && ax === 1) return 0 / 0;
    return sign * (y < 0 ? 1 / ax : ax);
  }
  if (parity === 0) return 0 / 0;
  let t1: number = 0;
  let t2: number = 0;
  let u: number = 0;
  let v: number = 0;
  if (ay >= 2147485696) {
    if (ay >= 18446761665895596032 || ax < 0.9999995231628418 || ax >= 1.0000009536743164) {
      return (ax - 1) * y > 0 ? sign / 0 : sign * 0;
    }
    let d: number = ax - 1;
    let q: number = (d * d) * (0.5 - d * (0.3333333333333333 - d * 0.25));
    u = 1.4426950216293335 * d;
    v = d * 1.9259629911266175e-8 - q * 1.4426950408889634;
    t1 = __f64_from_words(__f64_hi(u + v), 0);
    t2 = v - (t1 - u);
  }
  if (ay < 2147485696) {
    let n: number = -1023;
    if (ax < 2.2250738585072014e-308) {
      ax = ax * 9007199254740992;
      n = -1076;
    }
    let hx: number = __f64_hi(ax);
    let e: number = Math.floor(hx / 0x100000);
    let j: number = hx - e * 0x100000;
    n = n + e;
    let k: number = j > 0x3988e && j < 0xbb67a ? 1 : 0;
    let ix: number = j + 0x3ff00000;
    if (j >= 0xbb67a) {
      n = n + 1;
      ix = ix - 0x100000;
    }
    ax = __f64_from_words(ix, __f64_lo(ax));
    let bp: number = 1 + 0.5 * k;
    u = ax - bp;
    v = 1 / (ax + bp);
    let ss: number = u * v;
    let s_h: number = __f64_from_words(__f64_hi(ss), 0);
    let t_h: number = __f64_from_words(Math.floor(ix / 2) + 0x20080000 + k * 0x40000, 0);
    let t_l: number = ax - (t_h - bp);
    let s_l: number = v * ((u - s_h * t_h) - s_h * t_l);
    let s2: number = ss * ss;
    let r: number = s2 * s2 * (0.5999999999999946 + s2 * (0.4285714285785502 + s2 * (0.33333332981837743 + s2 * (0.272728123808534 + s2 * (0.23066074577556175 + s2 * 0.20697501780033842))))) + s_l * (s_h + ss);
    s2 = s_h * s_h;
    t_h = __f64_from_words(__f64_hi(3 + s2 + r), 0);
    t_l = r - ((t_h - 3) - s2);
    u = s_h * t_h;
    v = s_l * t_h + t_l * ss;
    let l_h: number = __f64_from_words(__f64_hi(u + v), 0);
    let l_l: number = v - (l_h - u);
    let z_h: number = 0.9617967009544373 * l_h;
    let z_l: number = -7.028461650952758e-9 * l_h + l_l * 0.9617966939259756 + k * 1.350039202129749e-8;
    let dp_h: number = k * 0.5849624872207642;
    t1 = __f64_from_words(__f64_hi(((z_h + z_l) + dp_h) + n), 0);
    t2 = z_l - (((t1 - n) - dp_h) - z_h);
  }
  let y1: number = __f64_from_words(__f64_hi(y), 0);
  let p_l: number = (y - y1) * t1 + y * t2;
  let p_h: number = y1 * t1;
  let z: number = p_l + p_h;
  if (z >= 1024) {
    if (z > 1024 || p_l + 8.008566259537294e-17 > z - p_h) return sign / 0;
  }
  if (z <= -1075) {
    if (z < -1075 || p_l <= z - p_h) return sign * 0;
  }
  let m: number = 0;
  let zh: number = Math.abs(__f64_from_words(__f64_hi(z), 0));
  if (zh >= 0.5000004768371582) {
    m = Math.floor(zh + 0.5);
    if (z < 0) m = -m;
    p_h = p_h - m;
  }
  let t: number = __f64_from_words(__f64_hi(p_l + p_h), 0);
  u = t * 0.6931471824645996;
  v = (p_l - (t - p_h)) * 0.6931471805599453 + t * -1.904654299957768e-9;
  z = u + v;
  let w: number = v - (z - u);
  t = z * z;
  t1 = z - t * (0.16666666666666602 + t * (-0.0027777777777015593 + t * (0.00006613756321437934 + t * (-0.0000016533902205465252 + t * 4.1381367970572385e-8))));
  z = 1 - ((z * t1) / ((t1 - 2) - (w + z * w)) - z);
  let hz: number = __f64_hi(z) + m * 0x100000;
  if (hz >= 0x100000) return sign * __f64_from_words(hz, __f64_lo(z));
  return sign * (__f64_from_words(hz + 0x3600000, __f64_lo(z)) * 5.551115123125783e-17);
}
`;

export const MATH_POW: MathLibraryFunction = {
  name: "Math_pow",
  arity: 2,
  callees: [F64_HIGH_WORD, F64_LOW_WORD, F64_FROM_WORDS],
  source: POW_SOURCE,
};
