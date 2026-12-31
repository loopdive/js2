// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** AES-GCM (NIST SP 800-38D): a counter encrypts the message, and a hash in a field of 2^128 numbers makes the tag. */
import type { BlockCipher } from "./blocks.js";
import { Blocks, wordAt, xorInto } from "./blocks.js";
import { Counter } from "./cipher-modes.js";
import type { Code } from "./sealed-stream.js";
import { SealedStream } from "./sealed-stream.js";

const BLOCK = 16;

/** What the four bits that a shift drops add at the other end. */
const DROPPED = Uint32Array.from({ length: 16 }, (_, bits) => {
  let sum = 0;
  for (let bit = 0; bit < 4; bit++) if (bits & (1 << bit)) sum ^= 0xe1000000 >>> (3 - bit);
  return sum;
});

/** GHASH, four bits at a time. The first bit of a block is the lowest power, so that times two is a shift to the right. */
class FieldHash implements Code {
  readonly blocks = new Blocks(() => this.#multiply());
  /** The key times each number of four bits, four words each. */
  readonly #products: Uint32Array;
  readonly #sum = new Uint32Array(4);
  /** Goes over the tag. */
  readonly #cover: Uint8Array;

  constructor(products: Uint32Array, cover: Uint8Array) {
    this.#products = products;
    this.#cover = cover;
  }

  /** What every hash under `key` needs. */
  static productsOf(key: Uint8Array): Uint32Array {
    const products = new Uint32Array(64);
    for (let word = 0; word < 4; word++) products[8 * 4 + word] = wordAt(key, 4 * word);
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
    return products;
  }

  #multiply(): void {
    const [products, sum, block] = [this.#products, this.#sum, this.blocks.block];
    for (let word = 0; word < 4; word++) sum[word] = sum[word]! ^ wordAt(block, 4 * word);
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

  finish(dataLength: number, length: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(BLOCK);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(0, BigInt(dataLength) * 8n);
    view.setBigUint64(8, BigInt(length) * 8n);
    this.blocks.update(bytes);
    this.#sum.forEach((word, index) => view.setUint32(4 * index, word));
    xorInto(bytes, 0, this.#cover);
    return bytes;
  }
}

/** The first counter: 12 bytes are its beginning, a nonce of another length is hashed. */
function firstCounter(products: Uint32Array, nonce: Uint8Array): Uint8Array {
  const start = new Uint8Array(BLOCK);
  if (nonce.length !== 12) {
    const hash = new FieldHash(products, start);
    hash.blocks.update(nonce);
    hash.blocks.align();
    return hash.finish(0, nonce.length);
  }
  start.set(nonce);
  start[BLOCK - 1] = 1;
  return start;
}

/** Makes the streams under one key, which each need only their nonce. */
export function gcmUnder(cipher: BlockCipher): (encrypts: boolean, nonce: Uint8Array) => SealedStream {
  const key = new Uint8Array(BLOCK);
  cipher.encrypt(key, key, 0);
  const products = FieldHash.productsOf(key);
  return (encrypts, nonce) => {
    const cover = new Uint8Array(BLOCK);
    const counter = new Counter(cipher, firstCounter(products, nonce), 32);
    counter.turn(cover);
    return new SealedStream(counter, new FieldHash(products, cover), encrypts);
  };
}

export const gcm = (cipher: BlockCipher, encrypts: boolean, nonce: Uint8Array): SealedStream =>
  gcmUnder(cipher)(encrypts, nonce);
