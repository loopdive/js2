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
//
// sin and cos on [-pi/4, pi/4], and tan there and at its quarter-turned
// argument, of x + y with y the tail of the reduced argument x (`k_sin.c`,
// `k_cos.c`, `k_tan.c`). The high-word tests are comparisons of |x|, as in
// `exp-log.ts`.
import type { MathLibraryFunction } from "./index.js";
import { F64_HIGH_PART } from "./words.js";

/** sin(x + y); `hasTail` is 0 when y is 0 because x was not reduced, for which the reference rounds differently. */
const KERNEL_SIN_SOURCE = `
export function __math_kernel_sin(x: number, y: number, hasTail: number): number {
  if (Math.abs(x) < 7.450580596923828e-9) return x;
  let z: number = x * x;
  let v: number = z * x;
  let r: number = 0.00833333333332249 + z * (-0.0001984126982985795 + z * (0.0000027557313707070068 + z * (-2.5050760253406863e-8 + z * 1.58969099521155e-10)));
  if (hasTail === 0) return x + v * (-0.16666666666666632 + z * r);
  return x - ((z * (0.5 * y - v * r) - y) - v * -0.16666666666666632);
}
`;

/** cos(x + y); from 0.3 on, 1 - z/2 is split at a `q` of about |x|/4 so that both differences are exact. */
const KERNEL_COS_SOURCE = `
export function __math_kernel_cos(x: number, y: number): number {
  let ax: number = Math.abs(x);
  if (ax < 7.450580596923828e-9) return 1;
  let z: number = x * x;
  let r: number = z * (0.0416666666666666 + z * (-0.001388888888887411 + z * (0.00002480158728947673 + z * (-2.7557314351390663e-7 + z * (2.087572321298175e-9 + z * -1.1359647557788195e-11)))));
  if (ax < 0.2999999523162842) return 1 - (0.5 * z - (z * r - x * y));
  let q: number = ax >= 0.7812504768371582 ? 0.28125 : 0.25 * __f64_high_part(ax);
  return (1 - q) - ((0.5 * z - q) - (z * r - x * y));
}
`;

/** -1 / (x + r), with the rounding errors of the sum and of the quotient corrected. */
const NEGATIVE_RECIPROCAL_SOURCE = `
export function __math_negative_reciprocal(x: number, r: number): number {
  let w: number = x + r;
  let z: number = __f64_high_part(w);
  let v: number = r - (z - x);
  let a: number = -1 / w;
  let t: number = __f64_high_part(a);
  return t + a * ((1 + t * z) + t * v);
}
`;

/** tan(x + y) for `k` = 1 and -1 / tan(x + y) for `k` = -1; from 0.6744 on through tan(pi/4 - |x + y|). */
const KERNEL_TAN_SOURCE = `
export function __math_kernel_tan(x: number, y: number, k: number): number {
  let ax: number = Math.abs(x);
  if (ax < 3.725290298461914e-9) return k === 1 ? x : __math_negative_reciprocal(x, y);
  let folded: boolean = ax >= 0.6743354797363281;
  let a: number = x;
  let b: number = y;
  if (folded) {
    a = (0.7853981633974483 - ax) + (3.061616997868383e-17 - (x < 0 ? -y : y));
    b = 0;
  }
  let z: number = a * a;
  let w: number = z * z;
  let r: number = 0.13333333333320124 + w * (0.021869488294859542 + w * (0.0035920791075913124 + w * (0.0005880412408202641 + w * (0.00007817944429395571 + w * -0.000018558637485527546))));
  let v: number = z * (0.05396825397622605 + w * (0.0088632398235993 + w * (0.0014562094543252903 + w * (0.0002464631348184699 + w * (0.00007140724913826082 + w * 0.00002590730518636337)))));
  let s: number = z * a;
  r = b + z * (s * (r + v) + b);
  r = r + 0.3333333333333341 * s;
  w = a + r;
  if (folded) return (x < 0 ? -1 : 1) * (k - 2 * (a - (w * w / (w + k) - r)));
  return k === 1 ? w : __math_negative_reciprocal(a, r);
}
`;

const NEGATIVE_RECIPROCAL: MathLibraryFunction = {
  name: "__math_negative_reciprocal",
  arity: 2,
  callees: [F64_HIGH_PART],
  source: NEGATIVE_RECIPROCAL_SOURCE,
};

export const KERNEL_SIN: MathLibraryFunction = {
  name: "__math_kernel_sin",
  arity: 3,
  callees: [],
  source: KERNEL_SIN_SOURCE,
};

export const KERNEL_COS: MathLibraryFunction = {
  name: "__math_kernel_cos",
  arity: 2,
  callees: [F64_HIGH_PART],
  source: KERNEL_COS_SOURCE,
};

export const KERNEL_TAN: MathLibraryFunction = {
  name: "__math_kernel_tan",
  arity: 3,
  callees: [NEGATIVE_RECIPROCAL],
  source: KERNEL_TAN_SOURCE,
};

/** In library order. */
export const TRIG_KERNEL_FUNCTIONS: readonly MathLibraryFunction[] = [
  KERNEL_SIN,
  KERNEL_COS,
  NEGATIVE_RECIPROCAL,
  KERNEL_TAN,
];
