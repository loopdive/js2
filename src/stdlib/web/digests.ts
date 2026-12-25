// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) SHA-1 and SHA-256 (FIPS 180-4) and HMAC (FIPS 198-1). */
import { concatenate } from "./streams.js";

export interface Digest {
  readonly name: string;
  readonly size: number;
  hash(bytes: Uint8Array): Uint8Array<ArrayBuffer>;
}

/** Both work on blocks of 64 bytes. */
const BLOCK = 64;

/** The message with its padding and its length in bits, as big-endian words. */
function paddedWords(bytes: Uint8Array): Uint32Array {
  const { length } = bytes;
  const words = new Uint32Array((((length + 8) >>> 6) + 1) << 4);
  for (let index = 0; index < length; index++) words[index >> 2]! |= bytes[index]! << (24 - 8 * (index & 3));
  words[length >> 2]! |= 0x80 << (24 - 8 * (length & 3));
  words[words.length - 2] = Math.floor(length / 0x20000000);
  words[words.length - 1] = length << 3;
  return words;
}

function bytesOfWords(words: Uint32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(words.length * 4);
  for (let index = 0; index < bytes.length; index++) bytes[index] = words[index >> 2]! >>> (24 - 8 * (index & 3));
  return bytes;
}

const left = (word: number, by: number): number => (word << by) | (word >>> (32 - by));

function sha1Block(state: Uint32Array, w: Uint32Array): void {
  for (let t = 16; t < 80; t++) w[t] = left(w[t - 3]! ^ w[t - 8]! ^ w[t - 14]! ^ w[t - 16]!, 1);
  let [a, b, c, d, e] = state as unknown as [number, number, number, number, number];
  for (let t = 0; t < 80; t++) {
    const mixed =
      t < 20
        ? ((b & c) | (~b & d)) + 0x5a827999
        : t < 40
          ? (b ^ c ^ d) + 0x6ed9eba1
          : t < 60
            ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc
            : (b ^ c ^ d) + 0xca62c1d6;
    const next = (left(a, 5) + mixed + e + w[t]!) | 0;
    e = d;
    d = c;
    c = left(b, 30);
    b = a;
    a = next;
  }
  [a, b, c, d, e].forEach((word, index) => (state[index]! += word));
}

const SHA256_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

function sha256Block(state: Uint32Array, w: Uint32Array): void {
  for (let t = 16; t < 64; t++) {
    const [x, y] = [w[t - 15]!, w[t - 2]!];
    const s0 = left(x, 25) ^ left(x, 14) ^ (x >>> 3);
    const s1 = left(y, 15) ^ left(y, 13) ^ (y >>> 10);
    w[t] = w[t - 16]! + s0 + w[t - 7]! + s1;
  }
  let [a, b, c, d, e, f, g, h] = state as unknown as [number, number, number, number, number, number, number, number];
  for (let t = 0; t < 64; t++) {
    const s1 = left(e, 26) ^ left(e, 21) ^ left(e, 7);
    const first = (h + s1 + ((e & f) ^ (~e & g)) + SHA256_CONSTANTS[t]! + w[t]!) | 0;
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

function digest(
  name: string,
  initial: readonly number[],
  rounds: number,
  block: (state: Uint32Array, schedule: Uint32Array) => void,
): Digest {
  return {
    name,
    size: initial.length * 4,
    hash(bytes) {
      const words = paddedWords(bytes);
      const state = new Uint32Array(initial);
      const schedule = new Uint32Array(rounds);
      for (let at = 0; at < words.length; at += BLOCK / 4) {
        schedule.set(words.subarray(at, at + BLOCK / 4));
        block(state, schedule);
      }
      return bytesOfWords(state);
    },
  };
}

export const DIGESTS: readonly Digest[] = [
  digest("SHA-1", [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], 80, sha1Block),
  digest(
    "SHA-256",
    [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19],
    64,
    sha256Block,
  ),
];

export function hmac({ hash }: Digest, secret: Uint8Array, message: Uint8Array): Uint8Array<ArrayBuffer> {
  const key = new Uint8Array(BLOCK);
  key.set(secret.length > BLOCK ? hash(secret) : secret);
  const inner = hash(concatenate([key.map((byte) => byte ^ 0x36), message]));
  return hash(concatenate([key.map((byte) => byte ^ 0x5c), inner]));
}

/** Whether both hold the same bytes, in a time that does not tell where they differ. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}
