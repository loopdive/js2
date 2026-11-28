// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The reference algorithms read and build doubles by their 32-bit words. The
// dialect cannot spell a reinterpretation, and its bitwise operators convert
// through ToInt32, so the three accesses are physical Wasm leaves that the
// dialect bodies call like any sibling.
import { buildF64FromWordsBody, buildF64HighWordBody, buildF64LowWordBody } from "../../wasm/physical/f64-words.js";
import type { MathLibraryFunction } from "./index.js";

/** High word of `x`, signed: negative exactly when the sign bit of `x` is set. */
export const F64_HIGH_WORD: MathLibraryFunction = {
  name: "__f64_hi",
  arity: 1,
  callees: [],
  build: buildF64HighWordBody,
};

/** Low word of `x`, in [0, 2^32). */
export const F64_LOW_WORD: MathLibraryFunction = {
  name: "__f64_lo",
  arity: 1,
  callees: [],
  build: buildF64LowWordBody,
};

/** The double with high word `hi` and low word `lo`; `lo` must be in [0, 2^32). */
export const F64_FROM_WORDS: MathLibraryFunction = {
  name: "__f64_from_words",
  arity: 2,
  callees: [],
  build: buildF64FromWordsBody,
};
