// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** AES-GCM (NIST SP 800-38D) and AES-CCM (SP 800-38C): the message is encrypted, and a tag proves it and what goes with it. */
import type { BlockCipher } from "./aes.js";
import type { Sealing } from "./cipher-modes.js";
import { Counter } from "./cipher-modes.js";

const BLOCK = 16;

/** What the four bits that a shift drops add at the other end. */
const DROPPED = Uint32Array.from({ length: 16 }, (_, bits) => {
  let sum = 0;
  for (let bit = 0; bit < 4; bit++) if (bits & (1 << bit)) sum ^= 0xe1000000 >>> (3 - bit);
  return sum;
});

/** GHASH, four bits at a time. The first bit of a block is the lowest power, so that times two is a shift to the right. */
export class FieldHash {
  /** The key times each number of four bits, four words each. */
  readonly #products = new Uint32Array(64);
  readonly #sum = new Uint32Array(4);
  readonly #block = new Uint8Array(BLOCK);
  #filled = 0;

  constructor(key: Uint8Array) {
    const products = this.#products;
    const view = new DataView(key.buffer, key.byteOffset, BLOCK);
    for (let word = 0; word < 4; word++) products[8 * 4 + word] = view.getUint32(4 * word);
    for (let number = 4; number > 0; number >>= 1) {
      const [from, to] = [8 * number, 4 * number];
      const dropped = products[from + 3]! & 1;
      for (let word = 3; word > 0; word--)
        products[to + word] = (products[from + word]! >>> 1) | (products[from + word - 1]! << 31);
      products[to] = (products[from]! >>> 1) ^ (dropped ? 0xe1000000 : 0);
    }
    for (let number = 3; number < 16; number++) {
      const high = 1 << (31 - Math.clz32(number));
      if (number === high) continue;
      for (let word = 0; word < 4; word++)
        products[4 * number + word] = products[4 * high + word]! ^ products[4 * (number - high) + word]!;
    }
  }

  #multiply(): void {
    const [products, sum, block] = [this.#products, this.#sum, this.#block];
    for (let word = 0; word < 4; word++) {
      const at = 4 * word;
      const next = (block[at]! << 24) | (block[at + 1]! << 16) | (block[at + 2]! << 8) | block[at + 3]!;
      sum[word] = sum[word]! ^ next;
    }
    let [first, second, third, fourth] = [0, 0, 0, 0];
    for (let place = 0; place < 32; place++) {
      const bits = (sum[3 - (place >> 3)]! >>> (4 * (place & 7))) & 15;
      const dropped = fourth & 15;
      fourth = (fourth >>> 4) | (third << 28);
      third = (third >>> 4) | (second << 28);
      second = (second >>> 4) | (first << 28);
      first = (first >>> 4) ^ DROPPED[dropped]!;
      first ^= products[4 * bits]!;
      second ^= products[4 * bits + 1]!;
      third ^= products[4 * bits + 2]!;
      fourth ^= products[4 * bits + 3]!;
    }
    sum[0] = first;
    sum[1] = second;
    sum[2] = third;
    sum[3] = fourth;
  }

  update(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at++) {
      this.#block[this.#filled++] = bytes[at]!;
      if (this.#filled < BLOCK) continue;
      this.#multiply();
      this.#filled = 0;
    }
  }
  /** Goes on with a new block. */
  align(): void {
    if (this.#filled > 0) this.update(new Uint8Array(BLOCK - this.#filled));
  }
  /** Two numbers of bytes, as bits, and then the sum. */
  finish(first: number, second: number): Uint8Array<ArrayBuffer> {
    this.align();
    const bytes = new Uint8Array(BLOCK);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(0, BigInt(first) * 8n);
    view.setBigUint64(8, BigInt(second) * 8n);
    this.update(bytes);
    this.#sum.forEach((word, index) => view.setUint32(4 * index, word));
    return bytes;
  }
}

/** Encrypts one block of zeros but for what is in `block`. */
function encrypted(cipher: BlockCipher, block: Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(BLOCK);
  bytes.set(block);
  cipher.encrypt(bytes, bytes, 0);
  return bytes;
}

const xored = (bytes: Uint8Array<ArrayBuffer>, other: Uint8Array): Uint8Array<ArrayBuffer> =>
  bytes.map((byte, index) => byte ^ other[index]!);

export class Gcm implements Sealing {
  readonly unit = 1;
  readonly pads = false;
  readonly #encrypts: boolean;
  readonly #counter: Counter;
  readonly #hash: FieldHash;
  /** Goes over the tag. */
  readonly #cover: Uint8Array;
  #dataLength = 0;
  #length = 0;

  constructor(cipher: BlockCipher, encrypts: boolean, nonce: Uint8Array) {
    const key = encrypted(cipher, new Uint8Array(0));
    let start = new Uint8Array(BLOCK);
    if (nonce.length === 12) {
      start.set(nonce);
      start[BLOCK - 1] = 1;
    } else {
      const hash = new FieldHash(key);
      hash.update(nonce);
      start = hash.finish(0, nonce.length);
    }
    this.#encrypts = encrypts;
    this.#hash = new FieldHash(key);
    this.#counter = new Counter(cipher, start, 32);
    this.#cover = new Uint8Array(BLOCK);
    this.#counter.turn(this.#cover);
  }
  addData(bytes: Uint8Array): void {
    this.#hash.update(bytes);
    this.#dataLength += bytes.length;
  }
  turn(bytes: Uint8Array): void {
    if (this.#length === 0) this.#hash.align();
    this.#length += bytes.length;
    if (!this.#encrypts) this.#hash.update(bytes);
    this.#counter.turn(bytes);
    if (this.#encrypts) this.#hash.update(bytes);
  }
  tag(): Uint8Array<ArrayBuffer> {
    if (this.#length === 0) this.#hash.align();
    return xored(this.#hash.finish(this.#dataLength, this.#length), this.#cover);
  }
}

/** The whole message has to come at once, and its length before the data. */
export class Ccm implements Sealing {
  readonly unit = 1;
  readonly pads = false;
  readonly #cipher: BlockCipher;
  readonly #encrypts: boolean;
  readonly #nonce: Uint8Array;
  readonly #tagLength: number;
  readonly #length: number;
  readonly #counter: Counter;
  readonly #cover = new Uint8Array(BLOCK);
  /** The last block of the chain that makes the tag. */
  #sum?: Uint8Array;

  constructor(cipher: BlockCipher, encrypts: boolean, nonce: Uint8Array, tagLength: number, length: number) {
    this.#cipher = cipher;
    this.#encrypts = encrypts;
    this.#nonce = new Uint8Array(nonce);
    this.#tagLength = tagLength;
    this.#length = length;
    const start = new Uint8Array(BLOCK);
    start[0] = 14 - nonce.length;
    start.set(nonce, 1);
    this.#counter = new Counter(cipher, start, 8 * (15 - nonce.length));
    this.#counter.turn(this.#cover);
  }
  #begin(hasData: boolean): Uint8Array {
    const block = new Uint8Array(BLOCK);
    for (let at = BLOCK - 1, rest = this.#length; rest > 0; at--, rest = Math.floor(rest / 256)) block[at] = rest % 256;
    block[0] = (hasData ? 64 : 0) + 4 * (this.#tagLength - 2) + 14 - this.#nonce.length;
    block.set(this.#nonce, 1);
    return encrypted(this.#cipher, block);
  }
  #chain(sum: Uint8Array, bytes: Uint8Array): Uint8Array {
    for (let at = 0; at < bytes.length; at += BLOCK) {
      const end = Math.min(BLOCK, bytes.length - at);
      for (let index = 0; index < end; index++) sum[index] = sum[index]! ^ bytes[at + index]!;
      this.#cipher.encrypt(sum, sum, 0);
    }
    return sum;
  }
  addData(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    const { length } = bytes;
    const isShort = length < 0xff00;
    const prefix = isShort ? [length >> 8, length] : [0xff, 0xfe, length >>> 24, length >> 16, length >> 8, length];
    const all = new Uint8Array(prefix.length + length);
    all.set(prefix);
    all.set(bytes, prefix.length);
    this.#sum = this.#chain(this.#begin(true), all);
  }
  turn(bytes: Uint8Array): void {
    const sum = this.#sum ?? this.#begin(false);
    if (!this.#encrypts) this.#counter.turn(bytes);
    this.#sum = this.#chain(sum, bytes);
    if (this.#encrypts) this.#counter.turn(bytes);
  }
  tag(): Uint8Array<ArrayBuffer> {
    const sum = this.#sum ?? this.#begin(false);
    return xored(new Uint8Array(sum), this.#cover).slice(0, this.#tagLength);
  }
}
