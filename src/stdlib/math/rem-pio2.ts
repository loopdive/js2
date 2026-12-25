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
// The reduction of x to y0 + y1 in [-pi/4, pi/4] with x = n*pi/2 + y0 + y1
// (`e_rem_pio2.c`). The result is module state (`trig-storage.ts`).
import type { MathLibraryFunction } from "./index.js";
import { KERNEL_REM_PIO2, KERNEL_REM_PIO2_FUNCTIONS, REMAINDER_NEGATE } from "./kernel-rem-pio2.js";
import { TRIG_REMAINDER_SET, TRIG_SCRATCH_SET, TRIG_TABLE } from "./trig-storage.js";
import { F64_HIGH_WORD, F64_SCALE } from "./words.js";

/** From about 2^20*pi/2 on: splits |x| into three 24-bit digits, drops trailing zero ones, and calls the kernel. */
const LARGE_REM_PIO2_SOURCE = `
export function __math_rem_pio2_large(ax: number): number {
  let e0: number = Math.floor(__f64_hi(ax) / 0x100000) - 1046;
  let z: number = __f64_scale(ax, -e0);
  let t: number = __math_scratch_set(0, Math.trunc(z));
  z = (z - t) * 16777216;
  t = __math_scratch_set(1, Math.trunc(z));
  z = __math_scratch_set(2, (z - t) * 16777216);
  return __math_kernel_rem_pio2(e0, z !== 0 ? 2 : t !== 0 ? 1 : 0);
}
`;

/**
 * Up to about 2^20*pi/2: Cody and Waite's subtraction of n*pi/2 with pi/2 in parts of 33 bits. The later parts are used
 * only when the earlier ones cancel: the exponent of y0 (`lost` below that of x) tells, and below n = 32 a high word that
 * is not that of n*pi/2 rules it out.
 */
const MEDIUM_REM_PIO2_SOURCE = `
export function __math_rem_pio2_medium(ax: number): number {
  let ix: number = __f64_hi(ax);
  let y0: number = 0;
  if (ix < 0x4002d97c) {
    let z: number = ax - 1.5707963267341256;
    let tail: number = 6.077100506506192e-11;
    if (ix === 0x3ff921fb) {
      z = z - 6.077100506303966e-11;
      tail = 2.0222662487959506e-21;
    }
    y0 = z - tail;
    __math_trig_remainder_set(y0, (z - y0) - tail);
    return 1;
  }
  let n: number = Math.trunc(ax * 0.6366197723675814 + 0.5);
  let r: number = ax - n * 1.5707963267341256;
  let w: number = n * 6.077100506506192e-11;
  y0 = r - w;
  if (n >= 32 || ix === __math_trig_table(n - 1)) {
    let exponent: number = Math.floor(ix / 0x100000);
    let t: number = r;
    if (exponent - Math.floor(__f64_hi(Math.abs(y0)) / 0x100000) > 16) {
      w = n * 6.077100506303966e-11;
      r = t - w;
      w = n * 2.0222662487959506e-21 - ((t - r) - w);
      y0 = r - w;
      if (exponent - Math.floor(__f64_hi(Math.abs(y0)) / 0x100000) > 49) {
        t = r;
        w = n * 2.0222662487111665e-21;
        r = t - w;
        w = n * 8.4784276603689e-32 - ((t - r) - w);
        y0 = r - w;
      }
    }
  }
  __math_trig_remainder_set(y0, (r - y0) - w);
  return n;
}
`;

/** Reduces a finite |x| > pi/4 and answers n modulo 4, reducing |x| and mirroring the result for a negative x. */
const REM_PIO2_SOURCE = `
export function __math_rem_pio2(x: number): number {
  let ax: number = Math.abs(x);
  let n: number = ax < 1647100 ? __math_rem_pio2_medium(ax) : __math_rem_pio2_large(ax);
  if (x < 0) {
    __math_trig_remainder_negate();
    n = -n;
  }
  return n - 4 * Math.floor(n * 0.25);
}
`;

const LARGE_REM_PIO2: MathLibraryFunction = {
  name: "__math_rem_pio2_large",
  arity: 1,
  callees: [F64_HIGH_WORD, F64_SCALE, TRIG_SCRATCH_SET, KERNEL_REM_PIO2],
  source: LARGE_REM_PIO2_SOURCE,
};

const MEDIUM_REM_PIO2: MathLibraryFunction = {
  name: "__math_rem_pio2_medium",
  arity: 1,
  callees: [F64_HIGH_WORD, TRIG_TABLE, TRIG_REMAINDER_SET],
  source: MEDIUM_REM_PIO2_SOURCE,
};

export const REM_PIO2: MathLibraryFunction = {
  name: "__math_rem_pio2",
  arity: 1,
  callees: [REMAINDER_NEGATE, MEDIUM_REM_PIO2, LARGE_REM_PIO2],
  source: REM_PIO2_SOURCE,
};

/** In library order, callees first. */
export const REM_PIO2_FUNCTIONS: readonly MathLibraryFunction[] = [
  ...KERNEL_REM_PIO2_FUNCTIONS,
  LARGE_REM_PIO2,
  MEDIUM_REM_PIO2,
  REM_PIO2,
];
