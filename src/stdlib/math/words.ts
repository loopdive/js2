// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The reference algorithms read and build doubles by their 32-bit words. The
// dialect cannot spell a reinterpretation, and its bitwise operators convert
// through ToInt32, so the accesses are physical Wasm leaves that the dialect
// bodies call like any sibling.
//
// A word that travels as a number costs a conversion each way. `__f64_hi` and
// `__f64_from_words` pay it and suit tests and exponents; `__f64_high_part`,
// `__f64_high_26` and `__f64_significand` stay on the bits, for the steps the result waits on.
import {
  buildF64FromWordsBody,
  buildF64HighPartBody,
  buildF64HighWordBody,
  buildF64Outward23Body,
  buildF64SignificandBody,
} from "../../wasm/physical/f64-words.js";
import type { MathLibraryFunction } from "./index.js";

/** High word of `x`, signed: negative exactly when the sign bit of `x` is set. */
export const F64_HIGH_WORD: MathLibraryFunction = {
  name: "__f64_hi",
  arity: 1,
  callees: [],
  build: buildF64HighWordBody,
};

/** The double with high word `hi` and low word `lo`; `lo` must be in [0, 2^32). */
export const F64_FROM_WORDS: MathLibraryFunction = {
  name: "__f64_from_words",
  arity: 2,
  callees: [],
  build: buildF64FromWordsBody,
};

/** `x` with its low word cleared: the leading 21 bits of its significand. */
export const F64_HIGH_PART: MathLibraryFunction = {
  name: "__f64_high_part",
  arity: 1,
  callees: [],
  build: () => buildF64HighPartBody(32),
};

/** `x` with its low 27 bits cleared: the leading 26 bits of its significand, so a product of two is exact. */
export const F64_HIGH_26: MathLibraryFunction = {
  name: "__f64_high_26",
  arity: 1,
  callees: [],
  build: () => buildF64HighPartBody(27),
};

/** `x` rounded away from zero to 23 bits, by at most two units of the last of them. */
export const F64_OUTWARD_23: MathLibraryFunction = {
  name: "__f64_outward_23",
  arity: 1,
  callees: [],
  build: buildF64Outward23Body,
};

/** The double in [1, 2) with the fraction bits of `x`; for a normal `x` this is |x| / 2^exponent. */
export const F64_SIGNIFICAND: MathLibraryFunction = {
  name: "__f64_significand",
  arity: 1,
  callees: [],
  build: buildF64SignificandBody,
};

/**
 * `v * 2^k` for an integer k in [-1077, 1024], rounded once. 2^k itself is not
 * a double at either end of that range, so those ends take two exact steps.
 */
export const F64_SCALE: MathLibraryFunction = {
  name: "__f64_scale",
  arity: 2,
  callees: [F64_FROM_WORDS],
  source: `
export function __f64_scale(v: number, k: number): number {
  if (k === 1024) return v * 2 * 8.98846567431158e307;
  if (k >= -1021) return v * __f64_from_words(0x3ff00000 + k * 0x100000, 0);
  return v * __f64_from_words(0x3ff00000 + (k + 1000) * 0x100000, 0) * 9.332636185032189e-302;
}
`,
};
