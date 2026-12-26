// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** SHA-512 and what is cut from it (FIPS 180-4), each number of 64 bits as two of 32. */
import { BlockHasher } from "./block-hasher.js";
import { ROOTS_HIGH } from "./constants.js";

/** The lower halves of its constants (FIPS 180-4 §4.2.3). */
// prettier-ignore
const ROOTS_LOW = new Uint32Array([0xd728ae22, 0x23ef65cd, 0xec4d3b2f, 0x8189dbbc, 0xf348b538, 0xb605d019, 0xaf194f9b, 0xda6d8118, 0xa3030242, 0x45706fbe, 0x4ee4b28c, 0xd5ffb4e2, 0xf27b896f, 0x3b1696b1, 0x25c71235, 0xcf692694, 0x9ef14ad2, 0x384f25e3, 0x8b8cd5b5, 0x77ac9c65, 0x592b0275, 0x6ea6e483, 0xbd41fbd4, 0x831153b5, 0xee66dfab, 0x2db43210, 0x98fb213f, 0xbeef0ee4, 0x3da88fc2, 0x930aa725, 0xe003826f, 0x0a0e6e70, 0x46d22ffc, 0x5c26c926, 0x5ac42aed, 0x9d95b3df, 0x8baf63de, 0x3c77b2a8, 0x47edaee6, 0x1482353b, 0x4cf10364, 0xbc423001, 0xd0f89791, 0x0654be30, 0xd6ef5218, 0x5565a910, 0x5771202a, 0x32bbd1b8, 0xb8d2d0c8, 0x5141ab53, 0xdf8eeb99, 0xe19b48a8, 0xc5c95a63, 0xe3418acb, 0x7763e373, 0xd6b2b8a3, 0x5defb2fc, 0x43172f60, 0xa1f0ab72, 0x1a6439ec, 0x23631e28, 0xde82bde9, 0xb2c67915, 0xe372532b, 0xea26619c, 0x21c0c207, 0xcde0eb1e, 0xee6ed178, 0x72176fba, 0xa2c898a6, 0xbef90dae, 0x131c471b, 0x23047d84, 0x40c72493, 0x15c9bebc, 0x9c100d4c, 0xcb3e42b6, 0xfc657e2a, 0x3ad6faec, 0x4a475817]);

/** The upper half of a number turned to the right by less than 32; with the halves changed over, the lower one. */
const turned = (high: number, low: number, by: number): number => (high >>> by) | (low << (32 - by));

/** The schedule: 80 numbers, the upper half of each before the lower one. */
function extend(w: Uint32Array): void {
  for (let t = 32; t < 160; t += 2) {
    const xh = w[t - 30]!;
    const xl = w[t - 29]!;
    const yh = w[t - 4]!;
    const yl = w[t - 3]!;
    const low =
      w[t - 31]! +
      ((turned(xl, xh, 1) ^ turned(xl, xh, 8) ^ turned(xl, xh, 7)) >>> 0) +
      w[t - 13]! +
      ((turned(yl, yh, 19) ^ turned(yh, yl, 29) ^ turned(yl, yh, 6)) >>> 0);
    const high =
      w[t - 32]! +
      ((turned(xh, xl, 1) ^ turned(xh, xl, 8) ^ (xh >>> 7)) >>> 0) +
      w[t - 14]! +
      ((turned(yh, yl, 19) ^ turned(yl, yh, 29) ^ (yh >>> 6)) >>> 0);
    w[t] = high + Math.floor(low / 0x100000000);
    w[t + 1] = low;
  }
}

function sha512Block(state: Uint32Array, w: Uint32Array): void {
  extend(w);
  // The eight numbers, from `at` on around the ring.
  const v = state.slice();
  for (let t = 0; t < 80; t++) {
    const at = 160 - 2 * t;
    const [a, b, c, d] = [at & 15, (at + 2) & 15, (at + 4) & 15, (at + 6) & 15] as const;
    const [e, f, g, h] = [(at + 8) & 15, (at + 10) & 15, (at + 12) & 15, (at + 14) & 15] as const;
    const eh = v[e]!;
    const el = v[e + 1]!;
    const firstLow =
      v[h + 1]! +
      ((turned(el, eh, 14) ^ turned(el, eh, 18) ^ turned(eh, el, 9)) >>> 0) +
      (((el & v[f + 1]!) ^ (~el & v[g + 1]!)) >>> 0) +
      ROOTS_LOW[t]! +
      w[2 * t + 1]!;
    const firstHigh =
      v[h]! +
      ((turned(eh, el, 14) ^ turned(eh, el, 18) ^ turned(el, eh, 9)) >>> 0) +
      (((eh & v[f]!) ^ (~eh & v[g]!)) >>> 0) +
      ROOTS_HIGH[t]! +
      w[2 * t]! +
      Math.floor(firstLow / 0x100000000);
    const ah = v[a]!;
    const al = v[a + 1]!;
    const secondLow =
      (firstLow >>> 0) +
      ((turned(al, ah, 28) ^ turned(ah, al, 2) ^ turned(ah, al, 7)) >>> 0) +
      (((al & v[b + 1]!) ^ (al & v[c + 1]!) ^ (v[b + 1]! & v[c + 1]!)) >>> 0);
    const secondHigh =
      firstHigh +
      ((turned(ah, al, 28) ^ turned(al, ah, 2) ^ turned(al, ah, 7)) >>> 0) +
      (((ah & v[b]!) ^ (ah & v[c]!) ^ (v[b]! & v[c]!)) >>> 0) +
      Math.floor(secondLow / 0x100000000);
    const sum = v[d + 1]! + (firstLow >>> 0);
    v[d] = v[d]! + firstHigh + Math.floor(sum / 0x100000000);
    v[d + 1] = sum;
    v[h] = secondHigh;
    v[h + 1] = secondLow;
  }
  for (let index = 0; index < 16; index += 2) {
    const low = state[index + 1]! + v[index + 1]!;
    state[index] = state[index]! + v[index]! + Math.floor(low / 0x100000000);
    state[index + 1] = low;
  }
}

const sha512Of = (size: number, initial: readonly number[]) => (): BlockHasher =>
  new BlockHasher(
    { size, block: 128, words: 160, isLittleEndian: false, compress: sha512Block },
    new Uint32Array(initial),
  );

// prettier-ignore
export const sha512 = sha512Of(64, [0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1, 0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179]);
// prettier-ignore
export const sha384 = sha512Of(48, [0xcbbb9d5d, 0xc1059ed8, 0x629a292a, 0x367cd507, 0x9159015a, 0x3070dd17, 0x152fecd8, 0xf70e5939, 0x67332667, 0xffc00b31, 0x8eb44a87, 0x68581511, 0xdb0c2e0d, 0x64f98fa7, 0x47b5481d, 0xbefa4fa4]);
// prettier-ignore
export const sha512Cut256 = sha512Of(32, [0x22312194, 0xfc2bf72c, 0x9f555fa3, 0xc84c64c2, 0x2393b86b, 0x6f53b151, 0x96387719, 0x5940eabd, 0x96283ee2, 0xa88effe3, 0xbe5e1e25, 0x53863992, 0x2b0199fc, 0x2c85b8aa, 0x0eb72ddc, 0x81c52ca2]);
// prettier-ignore
export const sha512Cut224 = sha512Of(28, [0x8c3d37c8, 0x19544da2, 0x73e19966, 0x89dcd4d6, 0x1dfab7ae, 0x32ff9c82, 0x679dd514, 0x582f9fcf, 0x0f6d2b69, 0x7bd44da8, 0x77e36f73, 0x04c48942, 0x3f9d85a8, 0x6a1d36c8, 0x1112e6ad, 0x91d692a1]);
