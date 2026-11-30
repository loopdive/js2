// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7442, #7513) The native string carrier's length limit, shared by the IR (repeat proofs), the legacy codegen
// prelude and the WasmGC backend's resources, which all build or guard native strings. It lives here, below all three,
// so none of them imports another for a constant.

/**
 * The largest native string, in UTF-16 code units: the largest result whose rope-doubling intermediates (repeat, pad
 * fill) stay below 2^31, so a sum of two lengths stays below 2^32. A builder asked for more throws RangeError (repeat,
 * pad) or traps (the concat kernels, #7513).
 */
export const NATIVE_STRING_MAX_LENGTH = 0x40000000;
