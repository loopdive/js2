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
import { F64_FROM_WORDS, F64_HIGH_WORD, F64_OUTWARD_23 } from "./words.js";

/**
 * cbrt(x): 5 bits by dividing the high word by 3, 23 bits by a polynomial that
 * approximates 1/cbrt, then one Newton step on a value rounded away from zero
 * to 23 bits, whose square is exact. Computed for |x|: each step is odd in x.
 */
const CBRT_SOURCE = `
export function Math_cbrt(x: number): number {
  if (x !== x || x === 0) return x;
  let ax: number = Math.abs(x);
  if (ax > 1.7976931348623157e308) return x;
  let high: number = ax < 2.2250738585072014e-308
    ? Math.floor(__f64_hi(ax * 18014398509481984) / 3) + 696219795
    : Math.floor(__f64_hi(ax) / 3) + 715094163;
  let t: number = __f64_from_words(high, 0);
  let r: number = t * t * (t / ax);
  t = __f64_outward_23(t * (1.87595182427177 + r * (-1.8849797954337717 + r * 1.6214297201053545) + r * r * r * (-0.758397934778766 + r * 0.14599619288661245)));
  r = ax / (t * t);
  t = t + t * ((r - t) / (t + t + r));
  return x < 0 ? -t : t;
}
`;

export const MATH_CBRT: MathLibraryFunction = {
  name: "Math_cbrt",
  arity: 1,
  callees: [F64_HIGH_WORD, F64_FROM_WORDS, F64_OUTWARD_23],
  source: CBRT_SOURCE,
};
