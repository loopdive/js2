// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8589) §23.1.3.41 Array.prototype[@@unscopables]: the own keys of its null-prototype object, each `true`, which an
 * object environment over an array does not resolve. The catalog's row and the `with` lowering's refusal share them.
 */
export const ARRAY_UNSCOPABLES: readonly string[] = Object.freeze([
  "at",
  "copyWithin",
  "entries",
  "fill",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "includes",
  "keys",
  "toReversed",
  "toSorted",
  "toSpliced",
  "values",
]);
