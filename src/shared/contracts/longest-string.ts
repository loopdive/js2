// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#7442, #9172) The native string carrier's length limit, in UTF-16 code units: V8's own (`2 ** 29 - 24`), just below
 * the longest i16 array V8 allocates, which traps past it. A builder asked for more throws RangeError, as an engine does.
 */
export const NATIVE_STRING_MAX_LENGTH = 0x1fffffe8;
/** The message of that RangeError. */
export const STRING_TOO_LONG = "Invalid string length";
