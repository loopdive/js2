// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** SHA-3 and SHAKE (FIPS 202): a sponge of 25 numbers of 64 bits, the lower half of each before the upper one. */
import type { Hasher } from "./block-hasher.js";

const STATE_BYTES = 200;

// prettier-ignore
const ROUND_LOW = new Uint32Array([0x00000001, 0x00008082, 0x0000808a, 0x80008000, 0x0000808b, 0x80000001, 0x80008081, 0x00008009, 0x0000008a, 0x00000088, 0x80008009, 0x8000000a, 0x8000808b, 0x0000008b, 0x00008089, 0x00008003, 0x00008002, 0x00000080, 0x0000800a, 0x8000000a, 0x80008081, 0x00008080, 0x80000001, 0x80008008]);
// prettier-ignore
const ROUND_HIGH = new Uint32Array([0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x00000000, 0x80000000, 0x80000000, 0x80000000, 0x00000000, 0x80000000]);
/** Where each number goes when they change places, beginning with the second one, and how far it turns. */
// prettier-ignore
const PLACES = [20, 14, 22, 34, 36, 6, 10, 32, 16, 42, 48, 8, 30, 46, 38, 26, 24, 4, 40, 28, 44, 18, 12, 2];
// prettier-ignore
const TURNS = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44];

/** One half of a number turned to the left; with the halves changed over, the other one. */
const turnedLeft = (half: number, other: number, by: number): number =>
  by === 0 ? half : (half << by) | (other >>> (32 - by));

function permute(s: Uint32Array): void {
  const c = new Uint32Array(10);
  for (let round = 0; round < 24; round++) {
    for (let x = 0; x < 10; x++) c[x] = s[x]! ^ s[x + 10]! ^ s[x + 20]! ^ s[x + 30]! ^ s[x + 40]!;
    for (let x = 0; x < 10; x += 2) {
      const before = (x + 8) % 10;
      const after = (x + 2) % 10;
      const low = c[before]! ^ turnedLeft(c[after]!, c[after + 1]!, 1);
      const high = c[before + 1]! ^ turnedLeft(c[after + 1]!, c[after]!, 1);
      for (let y = x; y < 50; y += 10) {
        s[y]! ^= low;
        s[y + 1]! ^= high;
      }
    }
    let low = s[2]!;
    let high = s[3]!;
    for (let t = 0; t < 24; t++) {
      const place = PLACES[t]!;
      const by = TURNS[t]! & 31;
      const [first, second] = TURNS[t]! < 32 ? [low, high] : [high, low];
      low = s[place]!;
      high = s[place + 1]!;
      s[place] = turnedLeft(first, second, by);
      s[place + 1] = turnedLeft(second, first, by);
    }
    for (let y = 0; y < 50; y += 10) {
      for (let x = 0; x < 10; x++) c[x] = s[y + x]!;
      for (let x = 0; x < 10; x++) s[y + x]! ^= ~c[(x + 2) % 10]! & c[(x + 4) % 10]!;
    }
    s[0] = s[0]! ^ ROUND_LOW[round]!;
    s[1] = s[1]! ^ ROUND_HIGH[round]!;
  }
}

class Sponge implements Hasher {
  readonly block: number;
  readonly size: number;
  /** The bits that tell SHA-3 from SHAKE, with the first one of the padding. */
  readonly #suffix: number;
  readonly #state = new Uint32Array(STATE_BYTES / 4);
  #at = 0;

  constructor(block: number, size: number, suffix: number) {
    this.block = block;
    this.size = size;
    this.#suffix = suffix;
  }

  #mix(at: number, byte: number): void {
    this.#state[at >> 2]! ^= byte << (8 * (at & 3));
  }

  update(bytes: Uint8Array): void {
    for (let index = 0; index < bytes.length; index++) {
      this.#mix(this.#at++, bytes[index]!);
      if (this.#at < this.block) continue;
      permute(this.#state);
      this.#at = 0;
    }
  }

  finish(length: number = this.size): Uint8Array<ArrayBuffer> {
    this.#mix(this.#at, this.#suffix);
    this.#mix(this.block - 1, 0x80);
    const hash = new Uint8Array(length);
    for (let index = 0; index < length; index++) {
      const at = index % this.block;
      if (at === 0) permute(this.#state);
      hash[index] = this.#state[at >> 2]! >>> (8 * (at & 3));
    }
    return hash;
  }

  copy(): Sponge {
    const other = new Sponge(this.block, this.size, this.#suffix);
    other.#state.set(this.#state);
    other.#at = this.#at;
    return other;
  }
}

/** SHA-3 with a hash of `size` bytes. */
export const sha3 = (size: number) => (): Hasher => new Sponge(STATE_BYTES - 2 * size, size, 0x06);

/** SHAKE128 has a `strength` of 16 bytes, SHAKE256 one of 32; `size` is what it answers without a length. */
export const shake = (strength: number, size: number) => (): Hasher =>
  new Sponge(STATE_BYTES - 2 * strength, size, 0x1f);
