// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** RIPEMD-160 (Dobbertin, Bosselaers and Preneel, 1996): two lines of five rounds each, one beside the other. */
import { BlockHasher, left } from "./block-hasher.js";

/** A digit of base 16 for each of the 80 steps. */
const steps = (digits: string): readonly number[] => Array.from(digits, (digit) => Number.parseInt(digit, 16));

interface Line {
  /** Which word of the block a step takes. */
  readonly words: readonly number[];
  readonly turns: readonly number[];
  readonly sums: readonly number[];
  /** The function of each round. */
  readonly mixes: readonly Mix[];
}

type Mix = (x: number, y: number, z: number) => number;

const MIXES: readonly Mix[] = [
  (x, y, z) => x ^ y ^ z,
  (x, y, z) => (x & y) | (~x & z),
  (x, y, z) => (x | ~y) ^ z,
  (x, y, z) => (x & z) | (y & ~z),
  (x, y, z) => x ^ (y | ~z),
];

const FIRST: Line = {
  words: steps("0123456789abcdef74d1a6f3c0952eb83ae49f812706db5c19ba08c4d37fe56240597c2ae138b6fd"),
  turns: steps("befc5879bdef6798768db97f7cf9b7dcbd67e9dfe8d65c75bcefef989e56865c9f5b68dc5cdeb856"),
  sums: [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e],
  mixes: MIXES,
};

const SECOND: Line = {
  words: steps("5e7092b4d6f81a3c6b370d5aef8c4912f5137e69b8c2a04d86413bf05c2d97aecfa4158762de039b"),
  turns: steps("899bdff5778beec69df7c89b77c76fdb97fb866ecd5edd75f58bee6e69c9c5f885c9c5e68d65fdbb"),
  sums: [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0],
  mixes: [...MIXES].reverse(),
};

function run({ words, turns, sums, mixes }: Line, state: Uint32Array, w: Uint32Array): number[] {
  let [a, b, c, d, e] = state as unknown as [number, number, number, number, number];
  for (let t = 0; t < 80; t++) {
    const round = t >> 4;
    const sum = (a + mixes[round]!(b, c, d) + w[words[t]!]! + sums[round]!) | 0;
    a = e;
    e = d;
    d = left(c, 10);
    c = b;
    b = (left(sum, turns[t]!) + a) | 0;
  }
  return [a, b, c, d, e];
}

function ripemd160Block(state: Uint32Array, w: Uint32Array): void {
  const first = run(FIRST, state, w);
  const second = run(SECOND, state, w);
  state.set(first.map((_, index) => state[(index + 1) % 5]! + first[(index + 2) % 5]! + second[(index + 3) % 5]!));
}

export const ripemd160 = (): BlockHasher =>
  new BlockHasher(
    { size: 20, block: 64, words: 16, isLittleEndian: true, compress: ripemd160Block },
    new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]),
  );
