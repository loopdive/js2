// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** AES key wrap: RFC 3394 for keys of whole 8 byte halves of blocks, and RFC 5649, which fills others up. */
import type { BlockCipher } from "./aes.js";

const HALF = 8;
/** What the first half of a block has to be when it is unwrapped. */
const WHOLE = new Uint8Array(HALF).fill(0xa6);
const FILLED = [0xa6, 0x59, 0x59, 0xa6];

/** Six rounds over all halves, each with the first one; the numbers of the steps go into that. */
function turnHalves(cipher: BlockCipher, bytes: Uint8Array<ArrayBuffer>, wraps: boolean): Uint8Array<ArrayBuffer> {
  const count = bytes.length / HALF - 1;
  const block = new Uint8Array(2 * HALF);
  block.set(bytes.subarray(0, HALF));
  const number = (step: number): void => {
    for (let at = HALF - 1, rest = step; rest > 0; at--, rest = Math.floor(rest / 256)) block[at] = block[at]! ^ rest;
  };
  for (let turn = 0; turn < 6 * count; turn++) {
    const step = wraps ? turn + 1 : 6 * count - turn;
    const place = HALF * (((step - 1) % count) + 1);
    if (!wraps) number(step);
    block.set(bytes.subarray(place, place + HALF), HALF);
    if (wraps) cipher.encrypt(block, block, 0);
    else cipher.decrypt(block, block, 0);
    bytes.set(block.subarray(HALF), place);
    if (wraps) number(step);
  }
  bytes.set(block.subarray(0, HALF));
  return bytes;
}

const isSame = (bytes: Uint8Array, other: Uint8Array): boolean => {
  let difference = 0;
  for (let index = 0; index < other.length; index++) difference |= bytes[index]! ^ other[index]!;
  return difference === 0;
};

/** `key` has at least 16 bytes, a multiple of 8. */
export function wrapKey(cipher: BlockCipher, key: Uint8Array, start: Uint8Array = WHOLE): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(HALF + key.length);
  bytes.set(start);
  bytes.set(key, HALF);
  return turnHalves(cipher, bytes, true);
}

/** The key, or undefined where `wrapped` is not one that was wrapped with this cipher. */
export function unwrapKey(
  cipher: BlockCipher,
  wrapped: Uint8Array,
  start: Uint8Array = WHOLE,
): Uint8Array<ArrayBuffer> | undefined {
  const bytes = turnHalves(cipher, new Uint8Array(wrapped), false);
  return isSame(bytes, start) ? bytes.slice(HALF) : undefined;
}

/** The start for a key of any length, whose first four bytes the caller may choose. */
function filledStart(length: number, first: ArrayLike<number>): Uint8Array {
  const start = new Uint8Array(HALF);
  start.set(first);
  new DataView(start.buffer).setUint32(4, length);
  return start;
}

export function wrapFilledKey(
  cipher: BlockCipher,
  key: Uint8Array,
  first: ArrayLike<number> = FILLED,
): Uint8Array<ArrayBuffer> {
  const filled = new Uint8Array(Math.ceil(key.length / HALF) * HALF);
  filled.set(key);
  const start = filledStart(key.length, first);
  if (filled.length > HALF) return wrapKey(cipher, filled, start);
  const block = new Uint8Array(2 * HALF);
  block.set(start);
  block.set(filled, HALF);
  cipher.encrypt(block, block, 0);
  return block;
}

export function unwrapFilledKey(
  cipher: BlockCipher,
  wrapped: Uint8Array,
  first: ArrayLike<number> = FILLED,
): Uint8Array<ArrayBuffer> | undefined {
  const bytes = new Uint8Array(wrapped);
  if (bytes.length > 2 * HALF) turnHalves(cipher, bytes, false);
  else cipher.decrypt(bytes, bytes, 0);
  const length = new DataView(bytes.buffer).getUint32(4);
  const most = bytes.length - HALF;
  if (length > most || length <= most - HALF || !isSame(bytes, filledStart(length, first))) return undefined;
  const isFilled = bytes.subarray(HALF + length).every((byte) => byte === 0);
  return isFilled ? bytes.slice(HALF, HALF + length) : undefined;
}
