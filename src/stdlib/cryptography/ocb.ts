// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** AES-OCB (RFC 7253): one pass over the message that encrypts it and makes the tag. */
import type { BlockCipher } from "./aes.js";
import type { Sealing } from "./cipher-modes.js";

const BLOCK = 16;

function xorInto(target: Uint8Array, other: Uint8Array, at = 0): void {
  for (let index = 0; index < BLOCK; index++) target[index] = target[index]! ^ other[at + index]!;
}

/** `block` times two, its first bit the highest power. */
function doubled(block: Uint8Array): Uint8Array<ArrayBuffer> {
  const twice = Uint8Array.from(block, (byte, index) => (byte << 1) | ((block[index + 1] ?? 0) >> 7));
  if (block[0]! & 0x80) twice[BLOCK - 1] = twice[BLOCK - 1]! ^ 0x87;
  return twice;
}

/** The end of a message in a block of its own: a bit marks where it ends. */
function filled(rest: Uint8Array): Uint8Array<ArrayBuffer> {
  const block = new Uint8Array(BLOCK);
  block.set(rest);
  block[rest.length] = 0x80;
  return block;
}

export class Ocb implements Sealing {
  readonly unit = BLOCK;
  readonly pads = false;
  readonly #cipher: BlockCipher;
  readonly #encrypts: boolean;
  /** For the end of a message, for the tag, and then for each block by how often two divides its number. */
  readonly #masks: Uint8Array[];
  readonly #offset: Uint8Array;
  readonly #sum = new Uint8Array(BLOCK);
  readonly #dataOffset = new Uint8Array(BLOCK);
  readonly #dataSum = new Uint8Array(BLOCK);
  #dataRest = new Uint8Array(0);
  #dataCount = 0;
  #count = 0;

  /** `nonce` has 1 to 15 bytes. */
  constructor(cipher: BlockCipher, encrypts: boolean, nonce: Uint8Array, tagLength: number) {
    this.#cipher = cipher;
    this.#encrypts = encrypts;
    const last = this.#encrypted(new Uint8Array(BLOCK));
    this.#masks = [last, doubled(last)];
    this.#offset = this.#firstOffset(nonce, tagLength);
  }
  #encrypted(block: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    this.#cipher.encrypt(block, block, 0);
    return block;
  }
  #firstOffset(nonce: Uint8Array, tagLength: number): Uint8Array {
    const block = new Uint8Array(BLOCK);
    block[0] = ((8 * tagLength) % 128) << 1;
    block.set(nonce, BLOCK - nonce.length);
    block[BLOCK - 1 - nonce.length] = block[BLOCK - 1 - nonce.length]! | 1;
    const shift = block[BLOCK - 1]! & 63;
    block[BLOCK - 1] = block[BLOCK - 1]! & 0xc0;
    const top = this.#encrypted(block);
    const wide = new Uint8Array(BLOCK + 8);
    wide.set(top);
    for (let index = 0; index < 8; index++) wide[BLOCK + index] = top[index]! ^ top[index + 1]!;
    const [bytes, bits] = [shift >> 3, shift & 7];
    return Uint8Array.from(
      { length: BLOCK },
      (_, index) => (wide[index + bytes]! << bits) | ((wide[index + bytes + 1] ?? 0) >> (8 - bits)),
    );
  }
  /** Moves `offset` to the block of the number `count`, from 1. */
  #move(offset: Uint8Array, count: number): void {
    const place = 2 + 31 - Math.clz32(count & -count);
    while (this.#masks.length <= place) this.#masks.push(doubled(this.#masks.at(-1)!));
    xorInto(offset, this.#masks[place]!);
  }
  #hashBlock(block: Uint8Array<ArrayBuffer>): void {
    xorInto(block, this.#dataOffset);
    xorInto(this.#dataSum, this.#encrypted(block));
  }
  addData(bytes: Uint8Array): void {
    const all = new Uint8Array(this.#dataRest.length + bytes.length);
    all.set(this.#dataRest);
    all.set(bytes, this.#dataRest.length);
    let at = 0;
    for (; at + BLOCK <= all.length; at += BLOCK) {
      this.#move(this.#dataOffset, ++this.#dataCount);
      this.#hashBlock(all.slice(at, at + BLOCK));
    }
    this.#dataRest = all.slice(at);
  }
  turn(bytes: Uint8Array): void {
    const [offset, block] = [this.#offset, new Uint8Array(BLOCK)];
    for (let at = 0; at < bytes.length; at += BLOCK) {
      this.#move(offset, ++this.#count);
      if (this.#encrypts) xorInto(this.#sum, bytes, at);
      block.set(offset);
      xorInto(block, bytes, at);
      if (this.#encrypts) this.#cipher.encrypt(block, block, 0);
      else this.#cipher.decrypt(block, block, 0);
      xorInto(block, offset);
      bytes.set(block, at);
      if (!this.#encrypts) xorInto(this.#sum, bytes, at);
    }
  }
  turnLast(rest: Uint8Array): void {
    xorInto(this.#offset, this.#masks[0]!);
    const key = this.#encrypted(new Uint8Array(this.#offset));
    if (this.#encrypts) xorInto(this.#sum, filled(rest));
    for (let index = 0; index < rest.length; index++) rest[index] = rest[index]! ^ key[index]!;
    if (!this.#encrypts) xorInto(this.#sum, filled(rest));
  }
  tag(): Uint8Array<ArrayBuffer> {
    if (this.#dataRest.length > 0) {
      xorInto(this.#dataOffset, this.#masks[0]!);
      this.#hashBlock(filled(this.#dataRest));
    }
    const block = new Uint8Array(this.#sum);
    xorInto(block, this.#offset);
    xorInto(block, this.#masks[1]!);
    const tag = this.#encrypted(block);
    xorInto(tag, this.#dataSum);
    return tag;
  }
}
