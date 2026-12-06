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
// comparison of |x| against the double with that high word and a zero low
// word. Where the reference returns `hi + lo` or `c + tiny` only to raise the
// inexact flag, the sum rounds to `hi` / `c`, and that double is written.
import type { MathLibraryFunction } from "./index.js";
import { F64_HIGH_PART, F64_HIGH_WORD } from "./words.js";

/** t * (s1 + s2): the odd series of atan(t) - t for |t| <= 7/16, as the reference splits it. */
const ATAN_SERIES: MathLibraryFunction = {
  name: "__math_atan_series",
  arity: 1,
  callees: [],
  source: `
export function __math_atan_series(t: number): number {
  let z: number = t * t;
  let w: number = z * z;
  let s1: number = z * (0.3333333333333293 + w * (0.14285714272503466 + w * (0.09090887133436507 + w * (0.06661073137387531 + w * (0.049768779946159324 + w * 0.016285820115365782)))));
  let s2: number = w * (-0.19999999999876483 + w * (-0.11111110405462356 + w * (-0.0769187620504483 + w * (-0.058335701337905735 + w * -0.036531572744216916))));
  return t * (s1 + s2);
}
`,
};

/** R(t) = p(t)/q(t), the rational approximation behind asin and acos: asin(x) = x + x*R(x^2) for |x| < 0.5. */
const ASIN_RATIONAL: MathLibraryFunction = {
  name: "__math_asin_rational",
  arity: 1,
  callees: [],
  source: `
export function __math_asin_rational(t: number): number {
  let p: number = t * (0.16666666666666666 + t * (-0.3255658186224009 + t * (0.20121253213486293 + t * (-0.04005553450067941 + t * (0.0007915349942898145 + t * 0.00003479331075960212)))));
  let q: number = 1 + t * (-2.403394911734414 + t * (2.0209457602335057 + t * (-0.6882839716054533 + t * 0.07703815055590194)));
  return p / q;
}
`,
};

/**
 * atan(x): |x| is reduced to |t| <= 7/16 by atan(x) = atan(c) + atan(t) for a
 * c in {0.5, 1, 1.5, inf}, chosen by the range of |x|, with atan(c) = hi + lo.
 * The ranges are tested widest first, each narrower one overwriting the
 * reduction, because the dialect has no `else`.
 */
export const MATH_ATAN: MathLibraryFunction = {
  name: "Math_atan",
  arity: 1,
  callees: [ATAN_SERIES],
  source: `
export function Math_atan(x: number): number {
  if (x !== x) return x;
  let ax: number = Math.abs(x);
  if (ax >= 73786976294838210000) return x > 0 ? 1.5707963267948966 : -1.5707963267948966;
  if (ax < 0.4375) {
    if (ax < 7.450580596923828e-9) return x;
    return x - __math_atan_series(x);
  }
  let hi: number = 1.5707963267948966;
  let lo: number = 6.123233995736766e-17;
  let t: number = -1 / ax;
  if (ax < 2.4375) {
    hi = 0.982793723247329;
    lo = 1.3903311031230998e-17;
    t = (ax - 1.5) / (1 + 1.5 * ax);
  }
  if (ax < 1.1875) {
    hi = 0.7853981633974483;
    lo = 3.061616997868383e-17;
    t = (ax - 1) / (ax + 1);
  }
  if (ax < 0.6875) {
    hi = 0.4636476090008061;
    lo = 2.2698777452961687e-17;
    t = (2 * ax - 1) / (2 + ax);
  }
  let z: number = hi - ((__math_atan_series(t) - lo) - t);
  return x < 0 ? -z : z;
}
`,
};

/**
 * atan2(y, x) = atan(|y/x|) placed in the quadrant of (x, y), after the
 * reference's special cases. `k` is the reference's high-word difference: about
 * the binary exponent of |y/x|, so beyond 2^60 the result is +-pi/2 and below
 * 2^-60 with x < 0 it is +-pi, without calling atan.
 */
export const MATH_ATAN2: MathLibraryFunction = {
  name: "Math_atan2",
  arity: 2,
  callees: [F64_HIGH_WORD, MATH_ATAN],
  source: `
export function Math_atan2(y: number, x: number): number {
  if (x !== x || y !== y) return x + y;
  if (x === 1) return Math_atan(y);
  if (y === 0) {
    if (__f64_hi(x) >= 0) return y;
    return __f64_hi(y) < 0 ? -3.141592653589793 : 3.141592653589793;
  }
  if (x === 0) return y < 0 ? -1.5707963267948966 : 1.5707963267948966;
  let ax: number = Math.abs(x);
  let ay: number = Math.abs(y);
  let z: number = 0;
  if (ax > 1.7976931348623157e308) {
    if (ay > 1.7976931348623157e308) z = x < 0 ? 2.356194490192345 : 0.7853981633974483;
    if (ay <= 1.7976931348623157e308) z = x < 0 ? 3.141592653589793 : 0;
    return y < 0 ? -z : z;
  }
  if (ay > 1.7976931348623157e308) return y < 0 ? -1.5707963267948966 : 1.5707963267948966;
  let k: number = Math.floor((__f64_hi(ay) - __f64_hi(ax)) / 1048576);
  if (k > 60) return y < 0 ? -1.5707963267948966 : 1.5707963267948966;
  if (x > 0 || k >= -60) z = Math_atan(ay / ax);
  if (x > 0) return y < 0 ? -z : z;
  if (y > 0) return 3.141592653589793 - (z - 1.2246467991473532e-16);
  return (z - 1.2246467991473532e-16) - 3.141592653589793;
}
`,
};

/**
 * asin(x) = x + x*R(x^2) for |x| < 0.5. Above, with t = (1 - |x|)/2 and
 * s = sqrt(t), asin|x| = pi/2 - 2*(s + s*R(t)); below 0.975 the reference
 * splits s at its low word (w) for the extra bits of pi/4 - 2w.
 */
export const MATH_ASIN: MathLibraryFunction = {
  name: "Math_asin",
  arity: 1,
  callees: [F64_HIGH_PART, ASIN_RATIONAL],
  source: `
export function Math_asin(x: number): number {
  if (x !== x) return x;
  let ax: number = Math.abs(x);
  if (ax >= 1) {
    if (ax === 1) return x * 1.5707963267948966 + x * 6.123233995736766e-17;
    return 0 / 0;
  }
  if (ax < 0.5) {
    if (ax < 7.450580596923828e-9) return x;
    return x + x * __math_asin_rational(x * x);
  }
  let t: number = (1 - ax) * 0.5;
  let s: number = Math.sqrt(t);
  let r: number = __math_asin_rational(t);
  let v: number = 1.5707963267948966 - (2 * (s + s * r) - 6.123233995736766e-17);
  if (ax < 0.9749999046325684) {
    let w: number = __f64_high_part(s);
    let c: number = (t - w * w) / (s + w);
    v = 0.7853981633974483 - ((2 * s * r - (6.123233995736766e-17 - 2 * c)) - (0.7853981633974483 - 2 * w));
  }
  return x > 0 ? v : -v;
}
`,
};

/**
 * acos(x) = pi/2 - (x + x*R(x^2)) for |x| < 0.5. Above, with z = (1 - |x|)/2
 * and s = sqrt(z): acos(x) = pi - 2*(s + s*R(z)) for x < 0, and
 * 2*(df + c + s*R(z)) for x > 0, with s split at its low word (df) and
 * c = (z - df^2)/(s + df) its correction.
 */
export const MATH_ACOS: MathLibraryFunction = {
  name: "Math_acos",
  arity: 1,
  callees: [F64_HIGH_PART, ASIN_RATIONAL],
  source: `
export function Math_acos(x: number): number {
  if (x !== x) return x;
  let ax: number = Math.abs(x);
  if (ax >= 1) {
    if (x === 1) return 0;
    if (x === -1) return 3.141592653589793;
    return 0 / 0;
  }
  if (ax < 0.5) {
    if (ax < 6.938900521352129e-18) return 1.5707963267948966;
    return 1.5707963267948966 - (x - (6.123233995736766e-17 - x * __math_asin_rational(x * x)));
  }
  let z: number = (1 - ax) * 0.5;
  let s: number = Math.sqrt(z);
  let r: number = __math_asin_rational(z);
  if (x < 0) return 3.141592653589793 - 2 * (s + (r * s - 6.123233995736766e-17));
  let df: number = __f64_high_part(s);
  let c: number = (z - df * df) / (s + df);
  return 2 * (df + (r * s + c));
}
`,
};

/** In library order: the helpers, then the members, callees first. */
export const INVERSE_TRIG_FUNCTIONS: readonly MathLibraryFunction[] = [
  ATAN_SERIES,
  ASIN_RATIONAL,
  MATH_ATAN,
  MATH_ATAN2,
  MATH_ASIN,
  MATH_ACOS,
];
