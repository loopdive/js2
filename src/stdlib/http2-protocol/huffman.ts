// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The Huffman code of RFC 7541, appendix B. Codes of one length follow each other in the order of their symbols. */
import type { ByteWriter } from "./bytes.js";
import { HeaderError } from "./header-error.js";

const SHORTEST = 5;
const LONGEST = 30;
const END = 256;
/** How many bits the code of each character has, and that of the end, which nobody may send. */
const LENGTHS = (
  "13 23 28 28 28 28 28 28 28 24 30 28 28 30 28 28 28 28 28 28 28 28 30 28 28 28 28 28 28 28 28 28 " +
  "6 10 10 12 13 6 8 11 10 10 8 11 8 6 6 6 5 5 5 6 6 6 6 6 6 6 7 8 15 6 12 10 " +
  "13 6 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 8 7 8 13 19 13 14 6 " +
  "15 5 6 5 6 5 6 6 6 5 7 7 6 6 6 5 6 7 6 5 5 6 7 7 7 7 7 15 11 14 13 28 " +
  "20 22 20 20 22 22 22 23 22 23 23 23 23 23 24 23 24 24 22 23 24 23 23 23 23 21 22 23 22 23 23 24 " +
  "22 21 20 22 22 23 23 21 23 22 22 24 21 22 23 23 21 21 22 21 23 22 23 23 20 22 22 22 23 22 22 23 " +
  "26 26 20 19 22 23 22 25 26 26 26 27 27 26 24 25 19 21 26 27 27 26 27 24 21 21 26 26 28 27 27 27 " +
  "20 24 20 21 22 21 21 23 22 22 25 25 24 24 26 23 26 27 26 26 27 27 27 27 27 28 27 27 27 27 27 26 30"
)
  .split(" ")
  .map(Number);

const codes = new Uint32Array(LENGTHS.length);
/** The symbols in the order of their codes. */
const symbols: number[] = [];
/** For each length the first code that is too large for it, and what turns a smaller one into its place in `symbols`. */
const limits = new Uint32Array(LONGEST + 1);
const offsets = new Int32Array(LONGEST + 1);
for (let length = SHORTEST, code = 0; length <= LONGEST; length++, code <<= 1) {
  offsets[length] = symbols.length - code;
  for (let symbol = 0; symbol <= END; symbol++) {
    if (LENGTHS[symbol] !== length) continue;
    codes[symbol] = code++;
    symbols.push(symbol);
  }
  limits[length] = code;
}

/** How many bytes `text` takes in this code. */
export function huffmanSize(text: string): number {
  let bits = 0;
  for (let index = 0; index < text.length; index++) bits += LENGTHS[text.charCodeAt(index) & 255]!;
  return Math.ceil(bits / 8);
}

export function writeHuffman(text: string, output: ByteWriter): void {
  let held = 0;
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    const symbol = text.charCodeAt(index) & 255;
    const code = codes[symbol]!;
    // A code can have 30 bits, and up to seven wait.
    for (let left = LENGTHS[symbol]!; left > 0; ) {
      const part = Math.min(left, 16);
      left -= part;
      held = (held << part) | ((code >>> left) & ((1 << part) - 1));
      count += part;
      for (; count >= 8; count -= 8) output.byte(held >>> (count - 8));
      held &= 255;
    }
  }
  // The last byte ends with ones, the start of the code for the end.
  if (count > 0) output.byte((held << (8 - count)) | (255 >>> count));
}

export function readHuffman(bytes: Uint8Array): string {
  let text = "";
  let code = 0;
  let length = 0;
  for (const byte of bytes) {
    for (let bit = 7; bit >= 0; bit--) {
      code = (code << 1) | ((byte >>> bit) & 1);
      if (++length < SHORTEST || code >= limits[length]!) continue;
      const symbol = symbols[code + offsets[length]!]!;
      if (symbol === END) throw new HeaderError();
      text += String.fromCharCode(symbol);
      code = 0;
      length = 0;
    }
  }
  if (length > 7 || code !== (1 << length) - 1) throw new HeaderError();
  return text;
}
