// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions of one `double` that are intrinsics of the IR. */
export const INTRINSICS_OF_ONE = [
  "exp",
  "expm1",
  "log",
  "log1p",
  "log2",
  "log10",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "sinh",
  "cosh",
  "tanh",
  "cbrt",
] as const;

/** Those that are one or two instructions. */
export const ROUNDINGS = ["floor", "ceil", "trunc"] as const;
export const INSTRUCTIONS = ["sqrt", "fabs"] as const;
