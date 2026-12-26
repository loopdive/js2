// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** SHA-256 and SHA-224 (FIPS 180-4). */
import { BlockHasher, left } from "./block-hasher.js";
import { ROOTS_HIGH } from "./constants.js";

function sha256Block(state: Uint32Array, w: Uint32Array): void {
  for (let t = 16; t < 64; t++) {
    const x = w[t - 15]!;
    const y = w[t - 2]!;
    const s0 = left(x, 25) ^ left(x, 14) ^ (x >>> 3);
    const s1 = left(y, 15) ^ left(y, 13) ^ (y >>> 10);
    w[t] = w[t - 16]! + s0 + w[t - 7]! + s1;
  }
  let [a, b, c, d, e, f, g, h] = state as unknown as [number, number, number, number, number, number, number, number];
  for (let t = 0; t < 64; t++) {
    const s1 = left(e, 26) ^ left(e, 21) ^ left(e, 7);
    const first = (h + s1 + ((e & f) ^ (~e & g)) + ROOTS_HIGH[t]! + w[t]!) | 0;
    const s0 = left(a, 30) ^ left(a, 19) ^ left(a, 10);
    const second = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + first) | 0;
    d = c;
    c = b;
    b = a;
    a = (first + second) | 0;
  }
  [a, b, c, d, e, f, g, h].forEach((word, index) => (state[index]! += word));
}

const sha256Of = (size: number, initial: readonly number[]) => (): BlockHasher =>
  new BlockHasher(
    { size, block: 64, words: 64, isLittleEndian: false, compress: sha256Block },
    new Uint32Array(initial),
  );

// prettier-ignore
export const sha256 = sha256Of(32, [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
// prettier-ignore
export const sha224 = sha256Of(28, [0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4]);
