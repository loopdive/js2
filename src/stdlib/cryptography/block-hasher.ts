// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the hashes that take a message in blocks share: the padding, the length, and the order of the bytes. */

/** A hash in the making. */
export interface Hasher {
  /** How many bytes it takes at once, which HMAC asks. */
  readonly block: number;
  /** How many bytes it answers; what an extendable one does without a length. */
  readonly size: number;
  update(bytes: Uint8Array): void;
  /** The hash, of `length` bytes where the function is extendable. The hasher is used up. */
  finish(length?: number): Uint8Array<ArrayBuffer>;
  copy(): Hasher;
}

export type MakeHasher = () => Hasher;

interface BlockHash {
  readonly size: number;
  readonly block: number;
  /** The length of the schedule, whose first words are those of the block. */
  readonly words: number;
  readonly isLittleEndian: boolean;
  readonly compress: (state: Uint32Array, schedule: Uint32Array) => void;
}

export const left = (word: number, by: number): number => (word << by) | (word >>> (32 - by));

export class BlockHasher implements Hasher {
  readonly #hash: BlockHash;
  readonly #state: Uint32Array;
  readonly #schedule: Uint32Array;
  readonly #pending: Uint8Array;
  #length = 0;

  constructor(hash: BlockHash, state: Uint32Array) {
    this.#hash = hash;
    this.#state = state;
    this.#schedule = new Uint32Array(hash.words);
    this.#pending = new Uint8Array(hash.block);
  }

  get block(): number {
    return this.#hash.block;
  }

  get size(): number {
    return this.#hash.size;
  }

  #take(bytes: Uint8Array, from: number): void {
    const { block, isLittleEndian, compress } = this.#hash;
    const schedule = this.#schedule;
    for (let word = 0; word < block >> 2; word++) {
      const at = from + 4 * word;
      schedule[word] = isLittleEndian
        ? bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)
        : (bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!;
    }
    compress(this.#state, schedule);
  }

  update(bytes: Uint8Array): void {
    const { block } = this.#hash;
    const filled = this.#length % block;
    this.#length += bytes.length;
    let at = 0;
    if (filled > 0) {
      at = Math.min(block - filled, bytes.length);
      this.#pending.set(bytes.subarray(0, at), filled);
      if (filled + at < block) return;
      this.#take(this.#pending, 0);
    }
    for (; at + block <= bytes.length; at += block) this.#take(bytes, at);
    this.#pending.set(bytes.subarray(at));
  }

  finish(): Uint8Array<ArrayBuffer> {
    const { size, block, isLittleEndian } = this.#hash;
    const length = this.#length;
    const field = block >> 3;
    const end = new Uint8Array(block - ((length + field) % block) + field);
    end[0] = 0x80;
    // The length in bits; a message has less than 2^53 bytes.
    for (let index = 0, rest = length * 8; rest > 0; index++, rest = Math.floor(rest / 256))
      end[isLittleEndian ? end.length - field + index : end.length - 1 - index] = rest % 256;
    this.update(end);
    const hash = new Uint8Array(size);
    for (let index = 0; index < size; index++) {
      const place = index & 3;
      hash[index] = this.#state[index >> 2]! >>> (8 * (isLittleEndian ? place : 3 - place));
    }
    return hash;
  }

  copy(): BlockHasher {
    const other = new BlockHasher(this.#hash, this.#state.slice());
    other.#pending.set(this.#pending);
    other.#length = this.#length;
    return other;
  }
}
