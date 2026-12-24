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
//
// As in `exp-log.ts`, each high-word test of the reference is the same
// comparison against the double with that high word and a zero low word.
import { LOG_REDUCTION, MATH_LOG } from "./exp-log.js";
import type { MathLibraryFunction } from "./index.js";
import { F64_HIGH_PART, F64_HIGH_WORD, F64_SCALE, F64_SIGNIFICAND } from "./words.js";

/**
 * expm1(x) = 2^k * (expm1(r) + 1) - 1 with x = k*ln2 + r, |r| <= 0.5*ln2, and
 * expm1(r) = r - e, where e comes from a Remez approximation in r^2/2.
 *
 * The two reduction branches of the reference are one expression, as in
 * `Math_exp`; `c` is the part of the reduction that r cannot hold. The scaling
 * by 2^k has the reference's cases: near k = 0 and +-1 the 1 joins without a
 * rounding, for k in [2, 19] as 1 - 2^-k, for k in [20, 56] after r and 2^-k,
 * and beyond that 2^-k is below the last place.
 */
const EXPM1_SOURCE = `
export function Math_expm1(x: number): number {
  if (x !== x) return x;
  if (x > 709.782712893384) return 1 / 0;
  if (x <= -38.81622314453125) return -1;
  let ax: number = Math.abs(x);
  if (ax < 5.551115123125783e-17) return x;
  let k: number = 0;
  if (ax >= 0.3465735912322998) {
    k = ax < 1.0397205352783203 ? (x < 0 ? -1 : 1) : Math.trunc(1.4426950408889634 * x + (x < 0 ? -0.5 : 0.5));
  }
  let hi: number = x - k * 0.6931471803691238;
  let lo: number = k * 1.9082149292705877e-10;
  let r: number = hi - lo;
  let c: number = hi - r - lo;
  let hfx: number = 0.5 * r;
  let hxs: number = r * hfx;
  let r1: number = 1 + hxs * (-0.03333333333333313 + hxs * (0.0015873015872548146 + hxs * (-0.0000793650757867488 + hxs * (0.000004008217827329362 + hxs * -2.0109921818362437e-7))));
  let t: number = 3 - r1 * hfx;
  let e: number = hxs * ((r1 - t) / (6 - r * t));
  if (k === 0) return r - (r * e - hxs);
  e = r * (e - c) - c - hxs;
  if (k === -1) return 0.5 * (r - e) - 0.5;
  if (k === 1) return r < -0.25 ? -2 * (e - (r + 0.5)) : 1 + 2 * (r - e);
  if (k <= -2 || k > 56) return __f64_scale(1 - (e - r), k) - 1;
  let unit: number = __f64_scale(1, -k);
  if (k < 20) return __f64_scale(1 - unit - (e - r), k);
  return __f64_scale(r - (e + unit) + 1, k);
}
`;

/**
 * log1p(x) = k*ln2 + log(1+f) with 1+x = 2^k * (1+f), sqrt(2)/2 < 1+f < sqrt(2),
 * and `Math_log`'s approximation in s = f/(2+f). `c` corrects for the bits
 * that 1+x loses; it is 0 where x is so large that u is x itself.
 *
 * `hu` is reduced to the 20 mantissa bits of the high word of u. The
 * reference's test for |f| < 2^-20 there, `hu == 0` after `hu` became
 * `(0x100000 - hu) >> 2` for the upper half, holds exactly for hu = 0 and for
 * hu > 0xffffc.
 */
const LOG1P_SOURCE = `
export function Math_log1p(x: number): number {
  if (x !== x) return x;
  if (x <= -1) return x === -1 ? -1 / 0 : 0 / 0;
  let ax: number = Math.abs(x);
  if (ax < 1.862645149230957e-9) return ax < 5.551115123125783e-17 ? x : x - x * x * 0.5;
  if (x > 1.7976931348623157e308) return x;
  let k: number = 0;
  let f: number = x;
  let c: number = 0;
  if (x <= -0.292893648147583 || x >= 0.4142136573791504) {
    let u: number = x < 9007199254740992 ? 1 + x : x;
    let hu: number = __f64_hi(u);
    let e: number = Math.floor(hu * 9.5367431640625e-7);
    hu = hu - e * 0x100000;
    k = e - 1023;
    if (x < 9007199254740992) c = (k > 0 ? 1 - (u - x) : x - (u - 1)) / u;
    let i: number = hu >= 0x6a09e ? 1 : 0;
    f = __f64_significand(u) * (1 - 0.5 * i) - 1;
    k = k + i;
    if (hu < 1 || hu > 0xffffc) {
      if (f === 0) return k * 0.6931471803691238 + (c + k * 1.9082149292705877e-10);
      let q: number = 0.5 * f * f * (1 - 0.6666666666666666 * f);
      return k * 0.6931471803691238 - (q - (k * 1.9082149292705877e-10 + c) - f);
    }
  }
  let hfsq: number = 0.5 * f * f;
  let s: number = f / (2 + f);
  let z: number = s * s;
  let R: number = z * (0.6666666666666735 + z * (0.3999999999940942 + z * (0.2857142874366239 + z * (0.22222198432149784 + z * (0.1818357216161805 + z * (0.15313837699209373 + z * 0.14798198605116586))))));
  if (k === 0) return f - (hfsq - s * (hfsq + R));
  return k * 0.6931471803691238 - (hfsq - (s * (hfsq + R) + (k * 1.9082149292705877e-10 + c)) - f);
}
`;

/**
 * log2(x) = k + log(1+f) / ln2 with `Math_log`'s reduction and approximation.
 * f - f*f/2 is split at its low word and 1/ln2 into two parts, so that the
 * leading product is exact; k joins by an exact sum.
 */
const LOG2_SOURCE = `
export function Math_log2(x: number): number {
${LOG_REDUCTION}  let hx: number = __f64_hi(v);
  let e: number = Math.floor(hx * 9.5367431640625e-7);
  let i: number = hx - e * 0x100000 >= 0x6a09c ? 1 : 0;
  k = k + e - 1023 + i;
  let f: number = __f64_significand(v) * (1 - 0.5 * i) - 1;
  let hfsq: number = 0.5 * f * f;
  let s: number = f / (2 + f);
  let z: number = s * s;
  let w: number = z * z;
  let t1: number = w * (0.3999999999940942 + w * (0.22222198432149784 + w * 0.15313837699209373));
  let t2: number = z * (0.6666666666666735 + w * (0.2857142874366239 + w * (0.1818357216161805 + w * 0.14798198605116586)));
  let r: number = s * (hfsq + (t2 + t1));
  let hi: number = __f64_high_part(f - hfsq);
  let lo: number = f - hi - hfsq + r;
  let high: number = hi * 1.4426950407214463;
  let low: number = (lo + hi) * 1.6751713164886512e-10 + lo * 1.4426950407214463;
  let sum: number = k + high;
  return low + (k - sum + high) + sum;
}
`;

/**
 * log10(x) = n*log10(2) + log(m) / ln10 with x = 2^n * m, m in [1, 2) for a
 * power k >= 0 and in [0.5, 1) otherwise, and log10(2) split so that n times
 * its leading part is exact.
 */
const LOG10_SOURCE = `
export function Math_log10(x: number): number {
${LOG_REDUCTION}  k = k + Math.floor(__f64_hi(v) * 9.5367431640625e-7) - 1023;
  let i: number = k < 0 ? 1 : 0;
  let n: number = k + i;
  let z: number = n * 3.694239077158931e-13 + 0.4342944819032518 * Math_log(__f64_significand(v) * (1 - 0.5 * i));
  return z + n * 0.30102999566361177;
}
`;

export const MATH_LOG2: MathLibraryFunction = {
  name: "Math_log2",
  arity: 1,
  callees: [F64_HIGH_WORD, F64_SIGNIFICAND, F64_HIGH_PART],
  source: LOG2_SOURCE,
};

export const MATH_LOG10: MathLibraryFunction = {
  name: "Math_log10",
  arity: 1,
  callees: [F64_HIGH_WORD, F64_SIGNIFICAND, MATH_LOG],
  source: LOG10_SOURCE,
};

export const MATH_EXPM1: MathLibraryFunction = {
  name: "Math_expm1",
  arity: 1,
  callees: [F64_SCALE],
  source: EXPM1_SOURCE,
};

export const MATH_LOG1P: MathLibraryFunction = {
  name: "Math_log1p",
  arity: 1,
  callees: [F64_HIGH_WORD, F64_SIGNIFICAND],
  source: LOG1P_SOURCE,
};
