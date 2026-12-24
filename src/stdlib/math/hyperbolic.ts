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
import { MATH_EXPM1, MATH_LOG1P } from "./exp-log-es2015.js";
import { MATH_EXP, MATH_LOG } from "./exp-log.js";
import type { MathLibraryFunction } from "./index.js";

/** exp(a) / 2 for a >= 22, where exp(-a) is below its last place: what sinh and cosh share. exp(a/2)^2 where exp(a) overflows. */
const HALF_EXP: MathLibraryFunction = {
  name: "__half_exp",
  arity: 1,
  callees: [MATH_EXP],
  source: `
export function __half_exp(a: number): number {
  if (a < 709.7822265625) return 0.5 * Math_exp(a);
  if (a > 710.4758600739439) return 1 / 0;
  let w: number = Math_exp(0.5 * a);
  return 0.5 * w * w;
}
`,
};

/** sinh(x) = (E + E/(E+1)) / 2 with E = expm1(|x|) below 22, signed as x. */
const SINH_SOURCE = `
export function Math_sinh(x: number): number {
  let ax: number = Math.abs(x);
  if (x !== x || ax < 3.725290298461914e-9) return x;
  let h: number = x < 0 ? -0.5 : 0.5;
  if (ax >= 22) return 2 * h * __half_exp(ax);
  let t: number = Math_expm1(ax);
  if (ax < 1) return h * (2 * t - (t * t) / (t + 1));
  return h * (t + t / (t + 1));
}
`;

/** cosh(x) = 1 + expm1(|x|)^2 / (2 exp(|x|)) below ln2/2, then (exp(|x|) + 1/exp(|x|)) / 2. */
const COSH_SOURCE = `
export function Math_cosh(x: number): number {
  if (x !== x) return x;
  let ax: number = Math.abs(x);
  if (ax >= 22) return __half_exp(ax);
  let t: number = 0;
  if (ax < 0.3465735912322998) {
    t = Math_expm1(ax);
    let w: number = 1 + t;
    return 1 + (t * t) / (w + w);
  }
  t = Math_exp(ax);
  return 0.5 * t + 0.5 / t;
}
`;

/** tanh(x) = 1 - 2/(expm1(2|x|) + 2) from 1 to 22, -t/(t + 2) with t = expm1(-2|x|) below 1, signed as x. */
const TANH_SOURCE = `
export function Math_tanh(x: number): number {
  let ax: number = Math.abs(x);
  if (x !== x || ax < 3.725290298461914e-9) return x;
  let z: number = 1;
  if (ax < 1) {
    let t: number = Math_expm1(-2 * ax);
    z = -t / (t + 2);
  } else if (ax < 22) {
    z = 1 - 2 / (Math_expm1(2 * ax) + 2);
  }
  return x < 0 ? -z : z;
}
`;

/** asinh(x) = log(|x| + sqrt(x^2 + 1)), signed as x: 2|x| above 2^28, and by log1p up to 2. */
const ASINH_SOURCE = `
export function Math_asinh(x: number): number {
  let ax: number = Math.abs(x);
  if (x !== x || ax < 3.725290298461914e-9) return x;
  let w: number = 0;
  if (ax >= 268435712) {
    w = Math_log(ax) + 0.6931471805599453;
  } else if (ax >= 2.000001907348633) {
    w = Math_log(2 * ax + 1 / (Math.sqrt(x * x + 1) + ax));
  } else {
    let t: number = x * x;
    w = Math_log1p(ax + t / (1 + Math.sqrt(1 + t)));
  }
  return x < 0 ? -w : w;
}
`;

/** acosh(x) = log(x + sqrt(x^2 - 1)): 2x above 2^28, and by log1p up to 2. */
const ACOSH_SOURCE = `
export function Math_acosh(x: number): number {
  if (x !== x) return x;
  if (x < 1) return 0 / 0;
  if (x >= 268435456) return Math_log(x) + 0.6931471805599453;
  if (x >= 2.000001907348633) return Math_log(2 * x - 1 / (x + Math.sqrt(x * x - 1)));
  let t: number = x - 1;
  return Math_log1p(t + Math.sqrt(2 * t + t * t));
}
`;

/** atanh(x) = log1p(2|x| / (1 - |x|)) / 2, signed as x. */
const ATANH_SOURCE = `
export function Math_atanh(x: number): number {
  let ax: number = Math.abs(x);
  if (x !== x || ax < 3.725290298461914e-9) return x;
  if (ax > 1) return 0 / 0;
  let t: number = ax + ax;
  t = 0.5 * Math_log1p(ax < 0.5 ? t + (t * ax) / (1 - ax) : t / (1 - ax));
  return x < 0 ? -t : t;
}
`;

/** Callees before callers, as `MATH_LIBRARY` requires. */
export const HYPERBOLIC_FUNCTIONS: readonly MathLibraryFunction[] = [
  HALF_EXP,
  { name: "Math_sinh", arity: 1, callees: [HALF_EXP, MATH_EXPM1], source: SINH_SOURCE },
  { name: "Math_cosh", arity: 1, callees: [HALF_EXP, MATH_EXP, MATH_EXPM1], source: COSH_SOURCE },
  { name: "Math_tanh", arity: 1, callees: [MATH_EXPM1], source: TANH_SOURCE },
  { name: "Math_asinh", arity: 1, callees: [MATH_LOG, MATH_LOG1P], source: ASINH_SOURCE },
  { name: "Math_acosh", arity: 1, callees: [MATH_LOG, MATH_LOG1P], source: ACOSH_SOURCE },
  { name: "Math_atanh", arity: 1, callees: [MATH_LOG1P], source: ATANH_SOURCE },
];
