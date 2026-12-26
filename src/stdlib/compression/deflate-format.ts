// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the writer and the reader of deflated data share (RFC 1951 §3.2). */

export const END_OF_BLOCK = 256;
/** Symbols from here on are lengths of a repetition. */
export const FIRST_LENGTH = 257;
export const STORED = 0;
export const FIXED = 1;
export const DYNAMIC = 2;
/** How many symbols of literals and lengths a block can use. */
export const LITERALS = 286;
/** The longest code of a literal, a length or a distance. */
export const LONGEST_CODE = 15;
export const MIN_MATCH = 3;
export const MAX_MATCH = 258;

/** The bits behind the codes of lengths, and of distances. */
export const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
export const DISTANCE_BITS = Array.from({ length: 30 }, (_, code) => (code < 4 ? 0 : (code >> 1) - 1));

/** The first value of each code, where each stands for `2 ** bits` values. */
function firstValues(bits: readonly number[], first: number): number[] {
  let next = first;
  return bits.map((count) => {
    const value = next;
    next += 1 << count;
    return value;
  });
}
export const LENGTHS = firstValues(LENGTH_BITS, MIN_MATCH);
LENGTHS[LENGTHS.length - 1] = MAX_MATCH;
export const DISTANCES = firstValues(DISTANCE_BITS, 1);

/** The order in which a block names the lengths of the codes for code lengths. */
export const LENGTH_CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
/** Codes for code lengths: the last length 3 to 6 times, zero 3 to 10 times, and zero 11 to 138 times. */
export const REPEAT = 16;
export const ZEROS = 17;
export const MANY_ZEROS = 18;
/** The bits behind the codes for code lengths, and the shortest run of each of the three. */
export const LENGTH_CODE_BITS = [...Array<number>(REPEAT).fill(0), 2, 3, 7];
export const LEAST_RUNS = [3, 3, 11];

export const FIXED_LENGTHS = Uint8Array.from({ length: 288 }, (_, symbol) =>
  symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8,
);
/** With two that stand for no distance. */
export const FIXED_DISTANCES = new Uint8Array(32).fill(5);

/** The canonical codes for code `lengths`, the first bit of each lowest, as they stand in the data. */
export function codesOf(lengths: Uint8Array): Uint16Array {
  const counts = new Uint16Array(LONGEST_CODE + 2);
  for (const length of lengths) if (length > 0) counts[length + 1]!++;
  const next = new Uint16Array(LONGEST_CODE + 2);
  for (let length = 1; length <= LONGEST_CODE; length++) next[length] = (next[length - 1]! + counts[length]!) << 1;
  return Uint16Array.from(lengths, (length) => (length === 0 ? 0 : reversed(next[length]!++, length)));
}

function reversed(code: number, length: number): number {
  let result = 0;
  for (let bit = 0; bit < length; bit++) result |= ((code >> bit) & 1) << (length - 1 - bit);
  return result;
}
