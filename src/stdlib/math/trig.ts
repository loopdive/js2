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
// As in `exp-log.ts`, the high-word tests of the reference are comparisons of
// |x| with the double that has that high word.
import type { MathLibraryFunction } from "./index.js";
import { REM_PIO2, REM_PIO2_FUNCTIONS } from "./rem-pio2.js";
import { TRIG_REMAINDER_HEAD, TRIG_REMAINDER_TAIL, TRIG_STORAGE_FUNCTIONS } from "./trig-storage.js";
import { KERNEL_COS, KERNEL_SIN, KERNEL_TAN, TRIG_KERNEL_FUNCTIONS } from "./trig-kernels.js";

/** The body of `Math_<member>`: `kernel` on [-pi/4, pi/4], else `reduced` over n, y0 and y1 with x = n*pi/2 + y0 + y1. */
const trigSource = (member: string, kernel: string, reduced: string): string => `
export function Math_${member}(x: number): number {
  let ax: number = Math.abs(x);
  if (ax < 0.7853984832763672) return ${kernel};
  if (!(ax <= 1.7976931348623157e308)) return 0 / 0;
  let n: number = __math_rem_pio2(x);
  let y0: number = __math_trig_head();
  let y1: number = __math_trig_tail();
  ${reduced}
}
`;

/** sin(y + n*pi/2) by the quadrant n; cos(x) is the same one quadrant on. */
const SIN_SOURCE = trigSource(
  "sin",
  "__math_kernel_sin(x, 0, 0)",
  `let s: number = n === 0 || n === 2 ? __math_kernel_sin(y0, y1, 1) : __math_kernel_cos(y0, y1);
  return n < 2 ? s : -s;`,
);

const COS_SOURCE = trigSource(
  "cos",
  "__math_kernel_cos(x, 0)",
  `let c: number = n === 0 || n === 2 ? __math_kernel_cos(y0, y1) : __math_kernel_sin(y0, y1, 1);
  return n === 0 || n === 3 ? c : -c;`,
);

const TAN_SOURCE = trigSource(
  "tan",
  "__math_kernel_tan(x, 0, 1)",
  "return __math_kernel_tan(y0, y1, n === 0 || n === 2 ? 1 : -1);",
);

const REDUCTION: readonly MathLibraryFunction[] = [REM_PIO2, TRIG_REMAINDER_HEAD, TRIG_REMAINDER_TAIL];

/** In library order: the storage accessors, the helpers, then the members. */
export const TRIG_FUNCTIONS: readonly MathLibraryFunction[] = [
  ...TRIG_STORAGE_FUNCTIONS,
  ...REM_PIO2_FUNCTIONS,
  ...TRIG_KERNEL_FUNCTIONS,
  { name: "Math_sin", arity: 1, callees: [...REDUCTION, KERNEL_SIN, KERNEL_COS], source: SIN_SOURCE },
  { name: "Math_cos", arity: 1, callees: [...REDUCTION, KERNEL_SIN, KERNEL_COS], source: COS_SOURCE },
  { name: "Math_tan", arity: 1, callees: [...REDUCTION, KERNEL_TAN], source: TAN_SOURCE },
];
