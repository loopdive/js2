// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How far a trial run goes, so that the time of a compile does not depend on what the program computes. */

/** Statements and expressions of one file, and the sizes of what they make. */
export const MAX_STEPS = 2_000_000;
/** Runs of one loop's body. */
export const MAX_ROUNDS = 2_000;
/** Calls within calls. */
export const MAX_DEPTH = 40;
/** The largest a BigInt gets, and the most it is shifted by. */
export const MAX_BITS = 1024;
/** Characters of a string, and elements that a built-in gives an array. */
export const MAX_TEXT = 50_000;
