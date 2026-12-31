// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a caller chooses, as zlib numbers it: how much it wants of what it wrote so far, and how to compress. */
export const NO_FLUSH = 0;
export const PARTIAL_FLUSH = 1;
export const FULL_FLUSH = 3;
export const FINISH = 4;
export const BLOCK_FLUSH = 5;

export const FILTERED = 1;
export const HUFFMAN_ONLY = 2;
export const RUNS_ONLY = 3;
export const FIXED_CODES_ONLY = 4;
