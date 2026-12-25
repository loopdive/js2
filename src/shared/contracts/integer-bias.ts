// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Added to an integer below 2^51, it gives an f64 whose low 32 bits are the ones of the integer (#9313, #9412). Any other
 * number gives some low 32 bits, so converting them back tells whether they are the number.
 */
export const INTEGER_BIAS = 2 ** 52 + 2 ** 51;
