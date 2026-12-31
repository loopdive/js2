// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** ChaCha20, and with Poly1305 the cipher with a tag of RFC 8439. */
import type { Mode, Sealing } from "./cipher-modes.js";

const BLOCK = 64;

/** `counter` has the 4 bytes of the first block's number and then the nonce, 16 in all. */
export class ChaCha20 implements Mode {
  readonly unit = 1;
  readonly pads = false;
  readonly #start = new Uint32Array(16);
  readonly #block = new Uint32Array(16);
  readonly #stream = new Uint8Array(BLOCK);
  #used = BLOCK;

  constructor(key: Uint8Array, counter: Uint8Array) {
    const words = (bytes: Uint8Array): Uint32Array => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      return Uint32Array.from({ length: bytes.length / 4 }, (_, index) => view.getUint32(4 * index, true));
    };
    this.#start.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
    this.#start.set(words(key), 4);
    this.#start.set(words(counter), 12);
  }

  #mix(a: number, b: number, c: number, d: number): void {
    const block = this.#block;
    let [first, second, third, fourth] = [block[a]! | 0, block[b]! | 0, block[c]! | 0, block[d]! | 0];
    first = (first + second) | 0;
    fourth ^= first;
    fourth = (fourth << 16) | (fourth >>> 16);
    third = (third + fourth) | 0;
    second ^= third;
    second = (second << 12) | (second >>> 20);
    first = (first + second) | 0;
    fourth ^= first;
    fourth = (fourth << 8) | (fourth >>> 24);
    third = (third + fourth) | 0;
    second ^= third;
    second = (second << 7) | (second >>> 25);
    block[a] = first;
    block[b] = second;
    block[c] = third;
    block[d] = fourth;
  }

  #next(): void {
    const [start, block, stream] = [this.#start, this.#block, this.#stream];
    block.set(start);
    for (let round = 0; round < 10; round++) {
      for (let column = 0; column < 4; column++) this.#mix(column, 4 + column, 8 + column, 12 + column);
      for (let column = 0; column < 4; column++)
        this.#mix(column, 4 + ((column + 1) & 3), 8 + ((column + 2) & 3), 12 + ((column + 3) & 3));
    }
    for (let index = 0; index < 16; index++) {
      const word = (block[index]! + start[index]!) | 0;
      stream[4 * index] = word;
      stream[4 * index + 1] = word >> 8;
      stream[4 * index + 2] = word >> 16;
      stream[4 * index + 3] = word >> 24;
    }
    start[12] = start[12]! + 1;
    // OpenSSL's `chacha20` counts on in the word behind it.
    if (start[12] === 0) start[13] = start[13]! + 1;
    this.#used = 0;
  }

  turn(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at++) {
      if (this.#used === BLOCK) this.#next();
      bytes[at] = bytes[at]! ^ this.#stream[this.#used++]!;
    }
  }
}

/** The numbers of Poly1305 are below 2^130, in six parts of 22 bits: sums of their products stay exact in a double. */
const PARTS = 6;
const PART = 2 ** 22;
const MASK = PART - 1;
/** 2^132 is 20 more than a multiple of 2^130 - 5. */
const WRAP = 20;

/** The bytes at `at` as four words, and `high` above them. */
function partsOf(view: DataView, at: number, high: number): number[] {
  const [a, b, c, d] = [0, 4, 8, 12].map((offset) => view.getUint32(at + offset, true)) as [
    number,
    number,
    number,
    number,
  ];
  return [
    a & MASK,
    ((a >>> 22) | (b << 10)) & MASK,
    ((b >>> 12) | (c << 20)) & MASK,
    (c >>> 2) & MASK,
    ((c >>> 24) | (d << 8)) & MASK,
    (d >>> 14) | (high << 18),
  ];
}

/** A number of the parts `parts`, lowest first. */
const numberOf = (parts: ArrayLike<number>): bigint =>
  Array.from(parts).reduceRight((sum, part) => sum * BigInt(PART) + BigInt(part), 0n);

export class Poly1305 {
  readonly #key: Float64Array;
  readonly #offset: bigint;
  #sum = new Float64Array(PARTS);
  readonly #block = new Uint8Array(16);
  readonly #view = new DataView(this.#block.buffer);
  #filled = 0;

  constructor(key: Uint8Array) {
    const bytes = new Uint8Array(key);
    for (const at of [3, 7, 11, 15]) bytes[at] = bytes[at]! & 15;
    for (const at of [4, 8, 12]) bytes[at] = bytes[at]! & 252;
    const view = new DataView(bytes.buffer);
    this.#key = Float64Array.from(partsOf(view, 0, 0));
    this.#offset = numberOf(partsOf(view, 16, 0));
  }

  #add(high: number): void {
    const [key, sum] = [this.#key, this.#sum];
    partsOf(this.#view, 0, high).forEach((part, index) => (sum[index] = sum[index]! + part));
    const next = new Float64Array(PARTS);
    let carry = 0;
    for (let place = 0; place < PARTS; place++) {
      let total = carry;
      for (let index = 0; index < PARTS; index++) {
        const other = place - index;
        total += sum[index]! * (other >= 0 ? key[other]! : WRAP * key[other + PARTS]!);
      }
      carry = Math.floor(total / PART);
      next[place] = total - carry * PART;
    }
    next[0] = next[0]! + carry * WRAP;
    carry = Math.floor(next[0]! / PART);
    next[0] = next[0]! - carry * PART;
    next[1] = next[1]! + carry;
    this.#sum = next;
  }

  update(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at++) {
      this.#block[this.#filled++] = bytes[at]!;
      if (this.#filled < 16) continue;
      this.#add(1);
      this.#filled = 0;
    }
  }
  /** Goes on with a new block. */
  align(): void {
    if (this.#filled > 0) this.update(new Uint8Array(16 - this.#filled));
  }
  finish(): Uint8Array<ArrayBuffer> {
    if (this.#filled > 0) {
      this.#block.fill(0, this.#filled);
      this.#block[this.#filled] = 1;
      this.#add(0);
    }
    const tag = (numberOf(this.#sum) % (2n ** 130n - 5n)) + this.#offset;
    const bytes = new Uint8Array(16);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(0, BigInt.asUintN(64, tag), true);
    view.setBigUint64(8, BigInt.asUintN(64, tag >> 64n), true);
    return bytes;
  }
}

export class ChaCha20Poly1305 implements Sealing {
  readonly unit = 1;
  readonly pads = false;
  readonly #encrypts: boolean;
  readonly #stream: ChaCha20;
  readonly #code: Poly1305;
  #dataLength = 0;
  #length = 0;

  /** `nonce` has 12 bytes. */
  constructor(key: Uint8Array, encrypts: boolean, nonce: Uint8Array) {
    const counter = new Uint8Array(16);
    counter.set(nonce, 4);
    this.#encrypts = encrypts;
    this.#stream = new ChaCha20(key, counter);
    const first = new Uint8Array(BLOCK);
    this.#stream.turn(first);
    this.#code = new Poly1305(first.subarray(0, 32));
  }
  addData(bytes: Uint8Array): void {
    this.#code.update(bytes);
    this.#dataLength += bytes.length;
  }
  turn(bytes: Uint8Array): void {
    if (this.#length === 0) this.#code.align();
    this.#length += bytes.length;
    if (!this.#encrypts) this.#code.update(bytes);
    this.#stream.turn(bytes);
    if (this.#encrypts) this.#code.update(bytes);
  }
  tag(): Uint8Array<ArrayBuffer> {
    this.#code.align();
    const lengths = new Uint8Array(16);
    const view = new DataView(lengths.buffer);
    view.setBigUint64(0, BigInt(this.#dataLength), true);
    view.setBigUint64(8, BigInt(this.#length), true);
    this.#code.update(lengths);
    return this.#code.finish();
  }
}
