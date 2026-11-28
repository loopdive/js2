// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The algorithms in this file are ported from V8's src/base/ieee754.cc, which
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
 * exp(x) = 2^k * exp(r) with x = k*ln2 + r, |r| <= 0.5*ln2, and exp(r) from a
 * degree-5 Remez approximation of R(r^2) = r*(exp(r)+1)/(exp(r)-1).
 *
 * The reference tests the high word of |x|; each test here is the same
 * comparison against the double that has that high word and a zero low word.
 * Its two reduction branches (|x| < 1.5*ln2 with k = +-1, and the general one)
 * are one expression because k*ln2HI and k*ln2LO are exact for k = +-1.
 * exp(1) returns the constant E because the reference does.
 */
const EXP_SOURCE = `
export function Math_exp(x: number): number {
  if (x !== x) return x;
  let ax: number = Math.abs(x);
  if (ax >= 709.7822265625) {
    if (ax > 1.7976931348623157e308) return x > 0 ? x : 0;
    if (x > 709.782712893384) return 1 / 0;
    if (x < -745.1332191019411) return 0;
  }
  if (ax < 3.725290298461914e-9) return 1 + x;
  let k: number = 0;
  if (ax >= 0.3465735912322998) {
    if (x === 1) return 2.718281828459045;
    k = ax < 1.0397205352783203 ? (x < 0 ? -1 : 1) : Math.trunc(1.4426950408889634 * x + (x < 0 ? -0.5 : 0.5));
  }
  let hi: number = x - k * 0.6931471803691238;
  let lo: number = k * 1.9082149292705877e-10;
  let r: number = hi - lo;
  let t: number = r * r;
  let c: number = r - t * (0.16666666666666602 + t * (-0.0027777777777015593 + t * (0.00006613756321437934 + t * (-0.0000016533902205465252 + t * 4.1381367970572385e-8))));
  if (k === 0) return 1 - ((r * c) / (c - 2) - r);
  let y: number = 1 - ((lo - (r * c) / (2 - c)) - hi);
  if (k === 1024) return y * 2 * 8.98846567431158e307;
  if (k >= -1021) return y * __f64_from_words(0x3ff00000 + k * 0x100000, 0);
  return y * __f64_from_words(0x3ff00000 + (k + 1000) * 0x100000, 0) * 9.332636185032189e-302;
}
`;

/**
 * log(x) = k*ln2 + log(1+f) with x = 2^k * (1+f), sqrt(2)/2 < 1+f < sqrt(2),
 * and log(1+f) = f - s*(f - R) where s = f/(2+f) and R is a degree-14 Remez
 * approximation in s.
 *
 * `hx` is reduced to the 20 mantissa bits of the high word, as in the
 * reference. Its integer tests on that word are written as ranges:
 * `(hx + 0x95f64) & 0x100000` is set exactly when hx >= 0x6a09c,
 * `(0xfffff & (2 + hx)) < 3` holds exactly for hx in {0xffffe, 0xfffff, 0}, and
 * `((hx - 0x6147a) | (0x6b851 - hx)) > 0` exactly when both terms are >= 0.
 */
const LOG_SOURCE = `
export function Math_log(x: number): number {
  if (x !== x) return x;
  let k: number = 0;
  let v: number = x;
  if (x < 2.2250738585072014e-308) {
    if (x === 0) return -1 / 0;
    if (x < 0) return 0 / 0;
    k = -54;
    v = x * 18014398509481984;
  }
  if (v > 1.7976931348623157e308) return v;
  let hx: number = __f64_hi(v);
  let e: number = Math.floor(hx / 0x100000);
  hx = hx - e * 0x100000;
  let i: number = hx >= 0x6a09c ? 1 : 0;
  v = __f64_from_words(hx + (i === 1 ? 0x3fe00000 : 0x3ff00000), __f64_lo(v));
  k = k + e - 1023 + i;
  let f: number = v - 1;
  if (hx < 1 || hx > 0xffffd) {
    if (f === 0) return k * 0.6931471803691238 + k * 1.9082149292705877e-10;
    let q: number = f * f * (0.5 - 0.3333333333333333 * f);
    if (k === 0) return f - q;
    return k * 0.6931471803691238 - ((q - k * 1.9082149292705877e-10) - f);
  }
  let s: number = f / (2 + f);
  let z: number = s * s;
  let w: number = z * z;
  let t1: number = w * (0.3999999999940942 + w * (0.22222198432149784 + w * 0.15313837699209373));
  let t2: number = z * (0.6666666666666735 + w * (0.2857142874366239 + w * (0.1818357216161805 + w * 0.14798198605116586)));
  let R: number = t2 + t1;
  if (hx >= 0x6147a && hx <= 0x6b851) {
    let hfsq: number = 0.5 * f * f;
    if (k === 0) return f - (hfsq - s * (hfsq + R));
    return k * 0.6931471803691238 - ((hfsq - (s * (hfsq + R) + k * 1.9082149292705877e-10)) - f);
  }
  if (k === 0) return f - s * (f - R);
  return k * 0.6931471803691238 - ((s * (f - R) - k * 1.9082149292705877e-10) - f);
}
`;

export const MATH_EXP: MathLibraryFunction = {
  name: "Math_exp",
  arity: 1,
  callees: [F64_FROM_WORDS],
  source: EXP_SOURCE,
};

export const MATH_LOG: MathLibraryFunction = {
  name: "Math_log",
  arity: 1,
  callees: [F64_HIGH_WORD, F64_LOW_WORD, F64_FROM_WORDS],
  source: LOG_SOURCE,
};
