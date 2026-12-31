// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** AES-CCM (NIST SP 800-38C): a chain over the message makes the tag, a counter encrypts both. */
import type { BlockCipher } from "./blocks.js";
import { joined, xorInto } from "./blocks.js";
import type { Sealing } from "./cipher-modes.js";
import { Counter } from "./cipher-modes.js";

const BLOCK = 16;

/** The whole message has to come at once, and its length before the data. */
export class Ccm implements Sealing {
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
    this.#cipher.encrypt(block, block, 0);
    return block;
  }
  #chain(sum: Uint8Array, bytes: Uint8Array): Uint8Array {
    for (let at = 0; at < bytes.length; at += BLOCK) {
      const end = Math.min(BLOCK, bytes.length - at);
      xorInto(sum, 0, bytes, at, end);
      this.#cipher.encrypt(sum, sum, 0);
    }
    return sum;
  }
  addData(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    const { length } = bytes;
    const isShort = length < 0xff00;
    const prefix = isShort ? [length >> 8, length] : [0xff, 0xfe, length >>> 24, length >> 16, length >> 8, length];
    this.#sum = this.#chain(this.#begin(true), joined(prefix, bytes));
  }
  turn(bytes: Uint8Array): void {
    const sum = this.#sum ?? this.#begin(false);
    if (!this.#encrypts) this.#counter.turn(bytes);
    this.#sum = this.#chain(sum, bytes);
    if (this.#encrypts) this.#counter.turn(bytes);
  }
  tag(): Uint8Array<ArrayBuffer> {
    const tag = new Uint8Array(this.#sum ?? this.#begin(false));
    xorInto(tag, 0, this.#cover);
    return tag.slice(0, this.#tagLength);
  }
}
