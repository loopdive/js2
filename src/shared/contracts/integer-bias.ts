// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Added to an integer below 2^51, it gives an f64 whose low 32 bits are the ones of the integer. Any other number gives
 * some low 32 bits, so converting them back tells whether they are the number: that is much faster than
 * `trunc_sat`, which rounds and tests whether it has to saturate (#9313).
 */
export const INTEGER_BIAS = 2 ** 52 + 2 ** 51;
