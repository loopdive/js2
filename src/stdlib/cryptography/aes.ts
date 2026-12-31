// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * AES (FIPS 197): one block at a time. It looks up tables, so the time it takes depends on the key and the data where
 * others can watch the cache.
 */
import { left } from "./block-hasher.js";

/** What turns single blocks; the modes of `cipher-modes.ts` make a cipher of it. */
export interface BlockCipher {
  /** The bytes of a block. */
  readonly size: number;
  /** Turns the block of `from` at `at` into the one of `to` at the same place. */
  encrypt(from: Uint8Array, to: Uint8Array, at: number): void;
  decrypt(from: Uint8Array, to: Uint8Array, at: number): void;
}

/** What one direction looks up: the bytes for the last round, and by byte the column that it adds in every other. */
interface Direction {
  readonly box: Uint8Array;
  readonly columns: Uint32Array;
  /**
   * Where the column begins that the second byte comes from: the next one, or on the way back the one before. Taking the
   * columns in this order makes both ways the same.
   */
  readonly next: number;
}

/** The product in the field of 2^8 numbers that AES counts in. */
function times(first: number, second: number): number {
  let product = 0;
  for (let one = first, other = second; other > 0; other >>= 1) {
    if (other & 1) product ^= one;
    one = (one << 1) ^ (one & 0x80 ? 0x11b : 0);
  }
  return product;
}

const direction = (
  next: number,
  [a, b, c, d]: readonly [number, number, number, number],
  box: Uint8Array,
): Direction => ({
  box,
  next,
  columns: Uint32Array.from(
    box,
    (byte) => (times(byte, a) << 24) | (times(byte, b) << 16) | (times(byte, c) << 8) | times(byte, d),
  ),
});

function makeBoxes(): [forth: Uint8Array, back: Uint8Array] {
  const [forth, back] = [new Uint8Array(256), new Uint8Array(256)];
  // `power` goes through all numbers but 0, and `inverse` through what each of them times makes 1.
  for (
    let count = 0, power = 1, inverse = 1;
    count < 255;
    count++, power = times(power, 3), inverse = times(inverse, 0xf6)
  ) {
    const turned = inverse ^ (inverse << 1) ^ (inverse << 2) ^ (inverse << 3) ^ (inverse << 4);
    forth[power] = turned ^ (turned >> 8) ^ 0x63;
  }
  forth[0] = 0x63;
  forth.forEach((byte, index) => (back[byte] = index));
  return [forth, back];
}

const [BOX, BACK_BOX] = makeBoxes();
const FORTH = direction(4, [2, 1, 1, 3], BOX);
const BACK = direction(12, [14, 9, 13, 11], BACK_BOX);

const wordAt = (bytes: Uint8Array, at: number): number =>
  (bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!;

function putWord(bytes: Uint8Array, at: number, word: number): void {
  bytes[at] = word >>> 24;
  bytes[at + 1] = word >>> 16;
  bytes[at + 2] = word >>> 8;
  bytes[at + 3] = word;
}

/** The new column where the bytes come from these, the first of the first and so on. */
const mixed = (columns: Uint32Array, first: number, second: number, third: number, fourth: number): number =>
  columns[first >>> 24]! ^
  left(columns[(second >>> 16) & 255]!, 24) ^
  left(columns[(third >>> 8) & 255]!, 16) ^
  left(columns[fourth & 255]!, 8);

/** The same in the last round. */
const chosen = (box: Uint8Array, first: number, second: number, third: number, fourth: number): number =>
  (box[first >>> 24]! << 24) |
  (box[(second >>> 16) & 255]! << 16) |
  (box[(third >>> 8) & 255]! << 8) |
  box[fourth & 255]!;

/** Each byte of `word` by way of the box. */
const boxed = (word: number): number => chosen(BOX, word, word, word, word);

/** The keys of all rounds, for a key of 16, 24 or 32 bytes. */
function roundKeys(key: Uint8Array): Uint32Array {
  const length = key.length >> 2;
  const keys = new Uint32Array(4 * (length + 7));
  for (let index = 0, constant = 1; index < keys.length; index++) {
    if (index < length) {
      keys[index] = wordAt(key, 4 * index);
      continue;
    }
    let word = keys[index - 1]!;
    if (index % length === 0) {
      word = boxed(left(word, 8)) ^ (constant << 24);
      constant = times(constant, 2);
    } else if (length === 8 && index % 8 === 4) word = boxed(word);
    keys[index] = keys[index - length]! ^ word;
  }
  return keys;
}

function turn(
  { box, columns, next }: Direction,
  keys: Uint32Array,
  from: Uint8Array,
  to: Uint8Array,
  at: number,
): void {
  const [places, last] = [16 - next, keys.length - 4];
  let first = wordAt(from, at) ^ keys[0]!;
  let second = wordAt(from, at + next) ^ keys[1]!;
  let third = wordAt(from, at + 8) ^ keys[2]!;
  let fourth = wordAt(from, at + places) ^ keys[3]!;
  for (let key = 4; key < last; key += 4) {
    const one = mixed(columns, first, second, third, fourth) ^ keys[key]!;
    const two = mixed(columns, second, third, fourth, first) ^ keys[key + 1]!;
    const three = mixed(columns, third, fourth, first, second) ^ keys[key + 2]!;
    fourth = mixed(columns, fourth, first, second, third) ^ keys[key + 3]!;
    first = one;
    second = two;
    third = three;
  }
  putWord(to, at, chosen(box, first, second, third, fourth) ^ keys[last]!);
  putWord(to, at + next, chosen(box, second, third, fourth, first) ^ keys[last + 1]!);
  putWord(to, at + 8, chosen(box, third, fourth, first, second) ^ keys[last + 2]!);
  putWord(to, at + places, chosen(box, fourth, first, second, third) ^ keys[last + 3]!);
}

/** The same for the way back: the rounds from the last to the first, with all but the outer two mixed. */
function keysBack(keys: Uint32Array): Uint32Array {
  const last = keys.length - 4;
  return keys.map((_, index) => {
    // The second and the fourth column change places, as in `turn`.
    const word = keys[last - (index & ~3) + (-index & 3)]!;
    if (index < 4 || index >= last) return word;
    const bytes = boxed(word);
    return mixed(BACK.columns, bytes, bytes, bytes, bytes);
  });
}

export class Aes implements BlockCipher {
  readonly size = 16;
  readonly #keys: Uint32Array;
  /** Most modes never go back. */
  #back?: Uint32Array;

  /** `key` has 16, 24 or 32 bytes. */
  constructor(key: Uint8Array) {
    this.#keys = roundKeys(key);
  }
  encrypt(from: Uint8Array, to: Uint8Array, at: number): void {
    turn(FORTH, this.#keys, from, to, at);
  }
  decrypt(from: Uint8Array, to: Uint8Array, at: number): void {
    turn(BACK, (this.#back ??= keysBack(this.#keys)), from, to, at);
  }
}
