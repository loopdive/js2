// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { GrowingWords } from "./growing-words.js";

const NO_ENTRY = -1;
const FEWEST_BUCKETS = 1 << 10;

/**
 * (#9853) Which value stands for a list of numbers. Entries leave in the reverse order they came in, as a walk leaves
 * the scopes it is in, and the newest entry of a list hides the older ones.
 *
 * A question is asked by adding words to an empty `key`.
 */
export class ValueNumbers {
  readonly key = new GrowingWords();
  /** The newest entry of each bucket. There are as many as a power of two. */
  #buckets = new Int32Array(FEWEST_BUCKETS).fill(NO_ENTRY);
  readonly #hashes = new GrowingWords();
  readonly #values = new GrowingWords();
  /** The entry of the same bucket that came before. */
  readonly #older = new GrowingWords();
  /** Where the words of an entry end; they start where those of the one before end. */
  readonly #ends = new GrowingWords();
  readonly #words = new GrowingWords();

  /** How many entries there are, to come back to with `leave`. */
  get size(): number {
    return this.#values.length;
  }

  /** The value of `key`. */
  find(): number | undefined {
    const hash = this.#hash();
    for (let entry = this.#buckets[this.#bucketOf(hash)]!; entry !== NO_ENTRY; entry = this.#older.at[entry]!)
      if (this.#hashes.at[entry] === hash && this.#isKeyOf(entry)) return this.#values.at[entry];
    return undefined;
  }

  add(value: number): void {
    const hash = this.#hash();
    if (this.size === this.#buckets.length) this.#spread();
    this.#older.push(NO_ENTRY);
    this.#values.push(value);
    this.#link(this.#hashes.push(hash), hash);
    for (let at = 0; at < this.key.length; at++) this.#words.push(this.key.at[at]!);
    this.#ends.push(this.#words.length);
  }

  /** Drops all entries but the first `size`. */
  leave(size: number): void {
    for (let entry = this.size - 1; entry >= size; entry--)
      this.#buckets[this.#bucketOf(this.#hashes.at[entry]!)] = this.#older.at[entry]!;
    this.#hashes.length = this.#values.length = this.#older.length = this.#ends.length = size;
    this.#words.length = this.#startOf(size);
  }

  #bucketOf(hash: number): number {
    return hash & (this.#buckets.length - 1);
  }

  /** Puts `entry` in front of those of its bucket. */
  #link(entry: number, hash: number): void {
    const bucket = this.#bucketOf(hash);
    this.#older.at[entry] = this.#buckets[bucket]!;
    this.#buckets[bucket] = entry;
  }

  /** Spreads the entries over twice as many buckets. */
  #spread(): void {
    this.#buckets = new Int32Array(this.#buckets.length * 2).fill(NO_ENTRY);
    for (let entry = 0; entry < this.size; entry++) this.#link(entry, this.#hashes.at[entry]!);
  }

  #startOf(entry: number): number {
    return entry === 0 ? 0 : this.#ends.at[entry - 1]!;
  }

  #isKeyOf(entry: number): boolean {
    const start = this.#startOf(entry);
    const { at, length } = this.key;
    if (this.#ends.at[entry]! - start !== length) return false;
    for (let index = 0; index < length; index++) if (this.#words.at[start + index] !== at[index]) return false;
    return true;
  }

  #hash(): number {
    const { at, length } = this.key;
    let hash = length;
    for (let index = 0; index < length; index++) hash = Math.imul(hash ^ at[index]!, 0x9e3779b1) ^ (hash >>> 15);
    return hash;
  }
}
