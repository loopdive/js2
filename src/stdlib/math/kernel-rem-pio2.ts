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
// Payne and Hanek's reduction of a large argument (`k_rem_pio2.c`). The
// reference's int32 values stay below 2^31 and its sums of products of two
// 24-bit digits below 2^53, so its integer operations are exact in f64
// arithmetic: a shift is `Math.floor` of a `__f64_scale`, a truncating cast is
// `Math.trunc`.
import type { MathLibraryFunction } from "./index.js";
import {
  PIO2_PIECES_OFFSET,
  TRIG_REMAINDER_HEAD,
  TRIG_REMAINDER_SET,
  TRIG_REMAINDER_TAIL,
  TRIG_SCRATCH_GET,
  TRIG_SCRATCH_SET,
  TRIG_TABLE,
  TWO_OVER_PI_OFFSET,
} from "./trig-storage.js";
import { F64_SCALE } from "./words.js";

// The scratch slots: `tx` (the 24-bit digits of |x|) at 0, then the reference's four working arrays of 20 entries.
const IQ = 3;
const F = 23;
const FQ = 43;
const Q = 63;

/** Negates the reduced argument. */
const REMAINDER_NEGATE_SOURCE = `
export function __math_trig_remainder_negate(): number {
  return __math_trig_remainder_set(-__math_trig_head(), -__math_trig_tail());
}
`;

/** q[i]: the digits of |x| (tx[0..jx]) times those of 2/pi (f), at the weight of digit i. */
const PAYNE_PRODUCT_SOURCE = `
export function __math_payne_product(i: number, jx: number): number {
  let sum: number = 0;
  let j: number = 0;
  while (j <= jx) {
    sum = sum + __math_scratch_get(j) * __math_scratch_get(${F} + jx + i - j);
    j = j + 1;
  }
  return __math_scratch_set(${Q} + i, sum);
}
`;

/** Distils q[0..jz] into 24-bit digits iq, least significant first; answers the leading part modulo 8. */
const PAYNE_DISTILL_SOURCE = `
export function __math_payne_distill(jz: number, q0: number): number {
  let z: number = __math_scratch_get(${Q} + jz);
  let i: number = 0;
  while (i < jz) {
    let carry: number = Math.trunc(5.960464477539063e-8 * z);
    __math_scratch_set(${IQ} + i, z - 16777216 * carry);
    i = i + 1;
    z = __math_scratch_get(${Q} + jz - i) + carry;
  }
  z = __f64_scale(z, q0);
  return z - 8 * Math.floor(z * 0.125);
}
`;

/** Replaces the fraction in iq[0..jz-1] by one minus it; answers whether it was nonzero. */
const PAYNE_COMPLEMENT_SOURCE = `
export function __math_payne_complement(jz: number): number {
  let carry: number = 0;
  let i: number = 0;
  while (i < jz) {
    let digit: number = __math_scratch_get(${IQ} + i);
    if (carry === 1) {
      __math_scratch_set(${IQ} + i, 0xffffff - digit);
    } else if (digit !== 0) {
      __math_scratch_set(${IQ} + i, 0x1000000 - digit);
      carry = 1;
    }
    i = i + 1;
  }
  return carry;
}
`;

/**
 * Answers how many more digits a fraction that cancelled to zero needs, after adding their products to q. The search
 * for a nonzero digit ends within iq[0..3]: no double is near enough to a multiple of pi/2 to clear all 96 bits.
 */
const PAYNE_EXTEND_SOURCE = `
export function __math_payne_extend(jz: number, jx: number, jv: number): number {
  let i: number = jz - 1;
  while (i >= 4) {
    if (__math_scratch_get(${IQ} + i) !== 0) return 0;
    i = i - 1;
  }
  let k: number = 1;
  while (__math_scratch_get(${IQ + 4} - k) === 0) k = k + 1;
  i = jz + 1;
  while (i <= jz + k) {
    __math_scratch_set(${F} + jx + i, __math_trig_table(${TWO_OVER_PI_OFFSET} + jv + i));
    __math_payne_product(i, jx);
    i = i + 1;
  }
  return k;
}
`;

/** The digits iq[0..jz], the last of weight 2^q0, times pi/2, as the reduced argument. */
const PAYNE_REMAINDER_SOURCE = `
export function __math_payne_remainder(jz: number, q0: number): number {
  let weight: number = __f64_scale(1, q0);
  let i: number = jz;
  while (i >= 0) {
    __math_scratch_set(${Q} + i, weight * __math_scratch_get(${IQ} + i));
    weight = weight * 5.960464477539063e-8;
    i = i - 1;
  }
  let sum: number = 0;
  i = 0;
  while (i <= jz) {
    sum = 0;
    let k: number = 0;
    while (k <= 4 && k <= i) {
      sum = sum + __math_trig_table(${PIO2_PIECES_OFFSET} + k) * __math_scratch_get(${Q} + jz - i + k);
      k = k + 1;
    }
    __math_scratch_set(${FQ} + i, sum);
    i = i + 1;
  }
  sum = 0;
  i = jz;
  while (i >= 0) {
    sum = sum + __math_scratch_get(${FQ} + i);
    i = i - 1;
  }
  let head: number = sum;
  sum = __math_scratch_get(${FQ}) - head;
  i = 1;
  while (i <= jz) {
    sum = sum + __math_scratch_get(${FQ} + i);
    i = i + 1;
  }
  return __math_trig_remainder_set(head, sum);
}
`;

/**
 * Payne and Hanek's reduction of the `jx` + 1 digits in tx, the first of weight 2^e0: n modulo 8. Only the digits of
 * 2/pi that matter to the fraction and to n are multiplied, five at first (the reference's jk = 4, for prec = 2).
 * From q0 = 0 on the leading digits of iq still hold integer bits, which move to n; below it z holds the fraction's
 * leading bits. `half` is 1 or 2 when the fraction is at least one half, 2 when z holds its leading bits: n is then
 * rounded up and the remainder is negative.
 */
const KERNEL_REM_PIO2_SOURCE = `
export function __math_kernel_rem_pio2(e0: number, jx: number): number {
  let jv: number = Math.trunc((e0 - 3) / 24);
  let q0: number = e0 - 24 * (jv + 1);
  let i: number = 0;
  while (i <= jx + 4) {
    let j: number = jv - jx + i;
    __math_scratch_set(${F} + i, j < 0 ? 0 : __math_trig_table(${TWO_OVER_PI_OFFSET} + j));
    i = i + 1;
  }
  i = 0;
  while (i <= 4) {
    __math_payne_product(i, jx);
    i = i + 1;
  }
  let jz: number = 4;
  let n: number = 0;
  let half: number = 0;
  let z: number = 0;
  let more: number = 1;
  while (more > 0) {
    z = __math_payne_distill(jz, q0);
    n = Math.trunc(z);
    z = z - n;
    half = z >= 0.5 ? 2 : 0;
    if (q0 >= 0) {
      let digit: number = __math_scratch_get(${IQ - 1} + jz);
      let carry: number = Math.floor(__f64_scale(digit, q0 - 24));
      n = n + carry;
      digit = __math_scratch_set(${IQ - 1} + jz, digit - __f64_scale(carry, 24 - q0));
      half = Math.floor(__f64_scale(digit, q0 - 23));
    }
    if (half > 0) {
      n = n + 1;
      let borrow: number = __math_payne_complement(jz);
      if (q0 > 0) {
        let digit: number = __math_scratch_get(${IQ - 1} + jz);
        let above: number = Math.floor(__f64_scale(digit, q0 - 24));
        __math_scratch_set(${IQ - 1} + jz, digit - __f64_scale(above, 24 - q0));
      }
      if (half === 2) z = (1 - z) - borrow * __f64_scale(1, q0);
    }
    more = z === 0 ? __math_payne_extend(jz, jx, jv) : 0;
    jz = jz + more;
  }
  if (z === 0) {
    jz = jz - 1;
    q0 = q0 - 24;
    while (__math_scratch_get(${IQ} + jz) === 0) {
      jz = jz - 1;
      q0 = q0 - 24;
    }
  } else {
    z = __f64_scale(z, -q0);
    if (z >= 16777216) {
      let carry: number = Math.trunc(5.960464477539063e-8 * z);
      __math_scratch_set(${IQ} + jz, z - 16777216 * carry);
      jz = jz + 1;
      q0 = q0 + 24;
      z = carry;
    }
    __math_scratch_set(${IQ} + jz, z);
  }
  __math_payne_remainder(jz, q0);
  if (half > 0) __math_trig_remainder_negate();
  return n;
}
`;

export const REMAINDER_NEGATE: MathLibraryFunction = {
  name: "__math_trig_remainder_negate",
  arity: 0,
  callees: [TRIG_REMAINDER_HEAD, TRIG_REMAINDER_TAIL, TRIG_REMAINDER_SET],
  source: REMAINDER_NEGATE_SOURCE,
};

const PAYNE_PRODUCT: MathLibraryFunction = {
  name: "__math_payne_product",
  arity: 2,
  callees: [TRIG_SCRATCH_GET, TRIG_SCRATCH_SET],
  source: PAYNE_PRODUCT_SOURCE,
};

const PAYNE_DISTILL: MathLibraryFunction = {
  name: "__math_payne_distill",
  arity: 2,
  callees: [TRIG_SCRATCH_GET, TRIG_SCRATCH_SET, F64_SCALE],
  source: PAYNE_DISTILL_SOURCE,
};

const PAYNE_COMPLEMENT: MathLibraryFunction = {
  name: "__math_payne_complement",
  arity: 1,
  callees: [TRIG_SCRATCH_GET, TRIG_SCRATCH_SET],
  source: PAYNE_COMPLEMENT_SOURCE,
};

const PAYNE_EXTEND: MathLibraryFunction = {
  name: "__math_payne_extend",
  arity: 3,
  callees: [TRIG_SCRATCH_GET, TRIG_SCRATCH_SET, TRIG_TABLE, PAYNE_PRODUCT],
  source: PAYNE_EXTEND_SOURCE,
};

const PAYNE_REMAINDER: MathLibraryFunction = {
  name: "__math_payne_remainder",
  arity: 2,
  callees: [TRIG_SCRATCH_GET, TRIG_SCRATCH_SET, TRIG_TABLE, TRIG_REMAINDER_SET, F64_SCALE],
  source: PAYNE_REMAINDER_SOURCE,
};

export const KERNEL_REM_PIO2: MathLibraryFunction = {
  name: "__math_kernel_rem_pio2",
  arity: 2,
  callees: [
    TRIG_SCRATCH_GET,
    TRIG_SCRATCH_SET,
    TRIG_TABLE,
    F64_SCALE,
    REMAINDER_NEGATE,
    PAYNE_PRODUCT,
    PAYNE_DISTILL,
    PAYNE_COMPLEMENT,
    PAYNE_EXTEND,
    PAYNE_REMAINDER,
  ],
  source: KERNEL_REM_PIO2_SOURCE,
};

/** In library order, callees first. */
export const KERNEL_REM_PIO2_FUNCTIONS: readonly MathLibraryFunction[] = [
  REMAINDER_NEGATE,
  PAYNE_PRODUCT,
  PAYNE_DISTILL,
  PAYNE_COMPLEMENT,
  PAYNE_EXTEND,
  PAYNE_REMAINDER,
  KERNEL_REM_PIO2,
];
