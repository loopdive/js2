// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The last bytes of a message, with those not looked at yet behind them, and where in them each three bytes stood before.
 * The sizes and the hash are those of zlib (`deflate.c`), so that both find the same repetitions.
 */
import { MAX_MATCH, MIN_MATCH } from "./deflate-format.js";

/** With so many bytes ahead a repetition of any length can be found. */
export const ENOUGH_AHEAD = MAX_MATCH + MIN_MATCH + 1;

/** How long to look for a repetition. */
export interface Search {
  /** With one of this length in hand, look a quarter as long. */
  readonly good: number;
  /** One of this length is taken at once. */
  readonly nice: number;
  /** How many places to try. */
  readonly places: number;
}

export class SlidingWindow {
  readonly #size: number;
  readonly bytes: Uint8Array;
  readonly #heads: Uint16Array;
  /** By a place, the last one before with the same hash; 0 is none. */
  readonly #earlier: Uint16Array;
  readonly #hashShift: number;
  #hash = 0;
  /** How many bytes before `at` have no hash yet, as nothing was behind them. */
  #unhashed = 0;
  /** The next byte to look at, and how many there are from it on. */
  at = 0;
  ahead = 0;
  /** Where the current block begins; negative once that slid out. */
  blockStart = 0;
  /** Where the repetition found last stood before. */
  found = 0;

  constructor(windowBits: number, hashBits: number) {
    this.#size = 1 << windowBits;
    this.bytes = new Uint8Array(2 * this.#size);
    this.#heads = new Uint16Array(1 << hashBits);
    this.#earlier = new Uint16Array(this.#size);
    this.#hashShift = Math.ceil(hashBits / MIN_MATCH);
  }

  /** The longest distance of a repetition. */
  get reach(): number {
    return this.#size - ENOUGH_AHEAD;
  }

  #slide(): void {
    const size = this.#size;
    this.bytes.copyWithin(0, size);
    this.at -= size;
    this.found -= size;
    this.blockStart -= size;
    this.#unhashed = Math.min(this.#unhashed, this.at);
    for (const places of [this.#heads, this.#earlier])
      for (let index = 0; index < places.length; index++) places[index] = Math.max(places[index]! - size, 0);
  }

  /** Takes of `input` from `from` until enough is ahead, and says where it stopped. */
  fill(input: Uint8Array, from: number): number {
    let next = from;
    do {
      if (this.at >= this.#size + this.reach) this.#slide();
      const end = this.at + this.ahead;
      const count = Math.min(this.bytes.length - end, input.length - next);
      this.bytes.set(input.subarray(next, next + count), end);
      next += count;
      this.ahead += count;
      this.#hashLate();
    } while (this.ahead < ENOUGH_AHEAD && next < input.length);
    return next;
  }

  #hashLate(): void {
    if (this.ahead + this.#unhashed < MIN_MATCH) return;
    const start = this.at - this.#unhashed;
    this.#beginHash(start);
    for (let place = start; this.#unhashed > 0 && this.ahead + this.#unhashed >= MIN_MATCH; place++) {
      this.enter(place);
      this.#unhashed--;
    }
  }

  #addToHash(byte: number): void {
    this.#hash = ((this.#hash << this.#hashShift) ^ byte) & (this.#heads.length - 1);
  }

  #beginHash(place: number): void {
    this.#hash = this.bytes[place]!;
    this.#addToHash(this.bytes[place + 1]!);
  }

  /** Goes on behind bytes that were not entered. */
  skipTo(place: number): void {
    this.at = place;
    this.#beginHash(place);
  }

  /** Remembers the three bytes from `place` on, and says where the same hash stood last. */
  enter(place: number): number {
    this.#addToHash(this.bytes[place + MIN_MATCH - 1]!);
    const before = this.#heads[this.#hash]!;
    this.#earlier[place & (this.#size - 1)] = before;
    this.#heads[this.#hash] = place;
    return before;
  }

  /** At the end of the input: the last bytes wait for what follows. */
  pause(isHashed: boolean): void {
    this.#unhashed = isHashed ? Math.min(this.at, MIN_MATCH - 1) : 0;
  }

  /** Forgets all places. */
  forget(): void {
    this.#heads.fill(0);
    if (this.ahead > 0) return;
    this.at = this.blockStart = this.#unhashed = 0;
  }

  /** Whether a repetition may begin at `place`, an answer of `enter`. */
  isInReach(place: number): boolean {
    return place !== 0 && this.at - place <= this.reach;
  }

  /** The length of the longest repetition from `at` on, which stood at `place` or earlier; no more than `least` is none. */
  longest(place: number, least: number, { good, nice, places }: Search): number {
    const { bytes, at } = this;
    const limit = Math.max(at - this.reach, 0);
    const enough = Math.min(nice, this.ahead);
    let best = least;
    let tries = least >= good ? places >> 2 : places;
    let start = place;
    do {
      const length = bytes[start + best] === bytes[at + best] ? this.#sameBytes(start) : 0;
      if (length > best) {
        this.found = start;
        best = length;
        if (length >= enough) break;
      }
      start = this.#earlier[start & (this.#size - 1)]!;
    } while (start > limit && --tries > 0);
    return Math.min(best, this.ahead);
  }

  /** How many bytes from `start` on are those from `at` on. */
  #sameBytes(start: number): number {
    const { bytes, at } = this;
    let length = 0;
    while (length < MAX_MATCH && bytes[start + length] === bytes[at + length]) length++;
    return length;
  }
}
