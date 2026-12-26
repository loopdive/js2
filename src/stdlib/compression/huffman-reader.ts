// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the symbols of a canonical Huffman code (RFC 1951 §3.2.2). */
import type { BitReader } from "./bit-reader.js";
import { codesOf, LONGEST_CODE } from "./deflate-format.js";

/** Codes up to this length are looked up at once. */
const QUICK_BITS = 9;
/** `HuffmanReader.next`: more data is needed, and no code begins like this. */
export const WAITING = -1;
export const NO_SYMBOL = -2;

export class HuffmanReader {
  /** By the next bits: `symbol << 4 | length`, 0 for a code that is longer or none. */
  readonly #quick = new Uint16Array(1 << QUICK_BITS);
  readonly #counts = new Uint16Array(LONGEST_CODE + 1);
  /** The symbols with a code, by their codes. */
  readonly #symbols: Uint16Array;
  /** The share of all bits that no code begins with, in parts of `2 ** LONGEST_CODE`; negative for too many codes. */
  readonly unused: number;

  constructor(lengths: Uint8Array) {
    for (const length of lengths) this.#counts[length]!++;
    this.#counts[0] = 0;
    const offsets = new Uint16Array(LONGEST_CODE + 2);
    let unused = 1 << LONGEST_CODE;
    for (let length = 1; length <= LONGEST_CODE; length++) {
      offsets[length + 1] = offsets[length]! + this.#counts[length]!;
      unused -= this.#counts[length]! << (LONGEST_CODE - length);
    }
    this.unused = unused;
    this.#symbols = new Uint16Array(offsets[LONGEST_CODE + 1]!);
    lengths.forEach((length, symbol) => {
      if (length > 0) this.#symbols[offsets[length]!++] = symbol;
    });
    if (unused < 0) return;
    const codes = codesOf(lengths);
    lengths.forEach((length, symbol) => {
      if (length === 0 || length > QUICK_BITS) return;
      for (let bits = codes[symbol]!; bits < this.#quick.length; bits += 1 << length)
        this.#quick[bits] = (symbol << 4) | length;
    });
  }

  /** How many symbols have a code. */
  get size(): number {
    return this.#symbols.length;
  }

  next(bits: BitReader): number {
    bits.has(LONGEST_CODE);
    const quick = this.#quick[bits.held & (this.#quick.length - 1)]!;
    const length = quick & 15;
    if (length === 0) return this.#longCode(bits);
    if (length > bits.count) return WAITING;
    bits.drop(length);
    return quick >> 4;
  }

  #longCode(bits: BitReader): number {
    if (bits.count === 0) return WAITING;
    // Only a code of a single symbol, or of none, leaves bits without a meaning: the first one tells.
    if (this.unused > 0) {
      bits.drop(1);
      return NO_SYMBOL;
    }
    let [code, first, index] = [0, 0, 0];
    for (let length = 1; length <= bits.count; length++) {
      code |= (bits.held >> (length - 1)) & 1;
      const count = this.#counts[length]!;
      if (code - first < count) {
        bits.drop(length);
        return this.#symbols[index + code - first]!;
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    return WAITING;
  }
}
