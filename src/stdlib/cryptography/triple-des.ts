// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Triple DES (FIPS 46-3), which old formats of keys still use. */
import type { BlockCipher } from "./aes.js";
import { left } from "./block-hasher.js";

/** The eight boxes, four rows of 16 numbers each. */
const BOXES = [
  "e4d12fb83a6c59070f74e2d1a6cb953841e8d62bfc973a50fc8249175b3ea06d",
  "f18e6b34972dc05a3d47f28ec01a69b50e7ba4d158c6932fd8a13f42b67c05e9",
  "a09e63f51dc7b428d709346a285ecbf1d6498f30b12c5ae71ad069874fe3b52c",
  "7de3069a1285bc4fd8b56f03472c1ae9a690cb7df13e52843f06a1d8945bc72e",
  "2c417ab6853fd0e9eb2c47d150fa3986421bad78f9c5630eb8c71e2d6f09a453",
  "c1af92680d34e75baf427c9561de0b389ef528c3704a1db6432c95fabe17608d",
  "4b2ef08d3c975a61d0b7491ae35c2f8614bdc37eaf6805926bd814a7950fe23c",
  "d2846fb1a93e50c71fd8a374c56b0e927b419ce206adf35821e74a8dfc90356b",
];
/** Which bit comes to each place, counted from 1 as in the standard. */
const MIXED = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];
const KEY_HALVES = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36, 63, 55,
  47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];
const ROUND_KEY = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2, 41, 52, 31, 37, 47, 55, 30,
  40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];
const ROUNDS = 16;
/** Before these rounds the halves of the key turn by one bit, before the others by two. */
const SINGLE_TURNS = [0, 1, 8, 15];

/** What each box makes of six bits, its four bits already where the round wants them. */
const TABLES = BOXES.map((box, index) =>
  Uint32Array.from({ length: 64 }, (_, six) => {
    const row = ((six >> 4) & 2) | (six & 1);
    const four = Number.parseInt(box[16 * row + ((six >> 1) & 15)]!, 16) << (28 - 4 * index);
    return MIXED.reduce((mixed, bit) => (mixed << 1) | ((four >>> (32 - bit)) & 1), 0);
  }),
);

/** Six bits for each box in each round. */
function roundKeys(key: Uint8Array): Uint8Array {
  let bits = KEY_HALVES.map((bit) => (key[(bit - 1) >> 3]! >> (7 - ((bit - 1) & 7))) & 1);
  const keys = new Uint8Array(ROUNDS * 8);
  for (let round = 0; round < ROUNDS; round++) {
    const turn = SINGLE_TURNS.includes(round) ? 1 : 2;
    bits = bits.map((_, place) => bits[place < 28 ? (place + turn) % 28 : 28 + ((place + turn) % 28)]!);
    ROUND_KEY.forEach((bit, place) => {
      const at = 8 * round + Math.floor(place / 6);
      keys[at] = (keys[at]! << 1) | bits[bit - 1]!;
    });
  }
  return keys;
}

/** The steps that sort the bits of a block into its halves: these bits of one half change places with some of the other. */
const SORTING: readonly (readonly [shift: number, mask: number])[] = [
  [4, 0x0f0f0f0f],
  [16, 0x0000ffff],
  [-2, 0x33333333],
  [-8, 0x00ff00ff],
  [1, 0x55555555],
];

function exchange(halves: Int32Array, [shift, mask]: readonly [number, number]): void {
  const [from, to] = shift > 0 ? [0, 1] : [1, 0];
  const distance = Math.abs(shift);
  const changed = ((halves[from]! >>> distance) ^ halves[to]!) & mask;
  halves[to] = halves[to]! ^ changed;
  halves[from] = halves[from]! ^ (changed << distance);
}

export class TripleDes implements BlockCipher {
  readonly size = 8;
  readonly #keys: readonly Uint8Array[];
  readonly #halves = new Int32Array(2);

  /** `key` has 24 bytes, for three keys. */
  constructor(key: Uint8Array) {
    this.#keys = [0, 8, 16].map((at) => roundKeys(key.subarray(at, at + 8)));
  }
  /** All rounds with one key, and the halves change places. */
  #rounds(keys: Uint8Array, encrypts: boolean): void {
    let [one, other] = [this.#halves[0]!, this.#halves[1]!];
    for (let count = 0; count < ROUNDS; count++) {
      const round = 8 * (encrypts ? count : ROUNDS - 1 - count);
      let mixed = 0;
      for (let box = 0; box < 8; box++)
        mixed ^= TABLES[box]![(left(other, (5 + 4 * box) & 31) & 63) ^ keys[round + box]!]!;
      [one, other] = [other, one ^ mixed];
    }
    this.#halves[0] = other;
    this.#halves[1] = one;
  }
  #turn(from: Uint8Array, to: Uint8Array, at: number, encrypts: boolean): void {
    const halves = this.#halves;
    for (let half = 0; half < 2; half++) {
      const place = at + 4 * half;
      halves[half] = (from[place]! << 24) | (from[place + 1]! << 16) | (from[place + 2]! << 8) | from[place + 3]!;
    }
    for (const step of SORTING) exchange(halves, step);
    // Forth, back and forth again; the other way round from the last key to the first.
    for (let index = 0; index < 3; index++)
      this.#rounds(this.#keys[encrypts ? index : 2 - index]!, encrypts === (index !== 1));
    for (const step of [...SORTING].reverse()) exchange(halves, step);
    for (let index = 0; index < 8; index++) to[at + index] = halves[index >> 2]! >>> (24 - 8 * (index & 3));
  }
  encrypt(from: Uint8Array, to: Uint8Array, at: number): void {
    this.#turn(from, to, at, true);
  }
  decrypt(from: Uint8Array, to: Uint8Array, at: number): void {
    this.#turn(from, to, at, false);
  }
}
