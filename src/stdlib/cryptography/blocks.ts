// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the ciphers share: blocks, words and bytes put together. */

/** What turns single blocks; the modes of `cipher-modes.ts` make a cipher of it. */
export interface BlockCipher {
  /** The bytes of a block. */
  readonly size: number;
  /** Turns the block of `from` at `at` into the one of `to` at the same place. */
  encrypt(from: Uint8Array, to: Uint8Array, at: number): void;
  decrypt(from: Uint8Array, to: Uint8Array, at: number): void;
}

/** Four bytes as a number, the first of them the highest. */
export const wordAt = (bytes: Uint8Array, at: number): number =>
  (bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!;

/** Adds `length` bytes of `other` from `from` on to those of `target` at `at`, bit by bit. */
export function xorInto(target: Uint8Array, at: number, other: Uint8Array, from = 0, length = other.length): void {
  for (let index = 0; index < length; index++) target[at + index] = target[at + index]! ^ other[from + index]!;
}

export const joined = (first: ArrayLike<number>, second: Uint8Array): Uint8Array<ArrayBuffer> =>
  together([first, second]);

/** All parts, one after the other. */
export function together(parts: readonly ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** Cuts what comes into blocks of 16 bytes for `take`. */
export class Blocks {
  readonly block = new Uint8Array(16);
  /** How many bytes wait in `block`. */
  filled = 0;
  readonly #take: () => void;

  constructor(take: () => void) {
    this.#take = take;
  }
  update(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at++) {
      this.block[this.filled++] = bytes[at]!;
      if (this.filled < 16) continue;
      this.#take();
      this.filled = 0;
    }
  }
  /** Fills a block that has begun with zeros. */
  align(): void {
    if (this.filled > 0) this.update(new Uint8Array(16 - this.filled));
  }
}
