// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compresses a message into deflated data (RFC 1951), with the choices of zlib (`deflate.c`) for each level. */
import { BitWriter } from "./bit-writer.js";
import { BlockWriter } from "./block-writer.js";
import { MAX_MATCH, MIN_MATCH } from "./deflate-format.js";
import {
  BLOCK_FLUSH,
  FILTERED,
  FINISH,
  FIXED_CODES_ONLY,
  FULL_FLUSH,
  HUFFMAN_ONLY,
  NO_FLUSH,
  PARTIAL_FLUSH,
  RUNS_ONLY,
} from "./options.js";
import { ENOUGH_AHEAD, type Search, SlidingWindow } from "./sliding-window.js";

interface Level extends Search {
  /** Whether a longer repetition that begins a byte later is looked for. */
  readonly isLazy: boolean;
  /** Lazy: how long one may be to look for a longer. Else: up to which length all its bytes are entered. */
  readonly most: number;
}

const level = (isLazy: boolean, good: number, most: number, nice: number, places: number): Level => ({
  isLazy,
  good,
  most,
  nice,
  places,
});
/** From level 1 on. */
const LEVELS: readonly Level[] = [
  level(false, 4, 4, 8, 4),
  level(false, 4, 5, 16, 8),
  level(false, 4, 6, 32, 32),
  level(true, 4, 4, 16, 16),
  level(true, 8, 16, 32, 32),
  level(true, 8, 16, 128, 128),
  level(true, 8, 32, 128, 256),
  level(true, 32, 128, 258, 1024),
  level(true, 32, 258, 258, 4096),
];
const DEFAULT_LEVEL = 6;
/** A repetition of three bytes from farther away costs more than the bytes. */
const TOO_FAR = 4096;
const LONGEST_STORED = 0xffff;

export interface DeflateOptions {
  readonly windowBits: number;
  readonly memLevel: number;
  /** 0 to 9, or -1 for the default. */
  readonly level: number;
  readonly strategy: number;
}

/** An empty flush after one that does as much changes nothing. */
const rank = (flush: number) => flush * 2 - (flush > FINISH ? 9 : 0);

export class Deflater {
  readonly out = new BitWriter();
  readonly #window: SlidingWindow;
  readonly #blocks: BlockWriter;
  #level: number;
  #strategy: number;
  #lastFlush = -1;
  isFinished = false;

  constructor({ windowBits, memLevel, level, strategy }: DeflateOptions) {
    this.#window = new SlidingWindow(Math.max(windowBits, 9), memLevel + 7);
    this.#blocks = new BlockWriter(this.out, 1 << (memLevel + 6));
    this.#level = level < 0 ? DEFAULT_LEVEL : level;
    this.#strategy = strategy;
  }

  get level(): number {
    return this.#level;
  }

  get strategy(): number {
    return this.#strategy;
  }

  /** Bytes that the message may repeat, though the data does not hold them. */
  setDictionary(dictionary: Uint8Array): void {
    const window = this.#window;
    let from = Math.max(dictionary.length - window.bytes.length / 2, 0);
    do {
      from = window.fill(dictionary, from);
      const places = Math.max(window.ahead - (MIN_MATCH - 1), 0);
      for (let count = 0; count < places; count++) window.enter(window.at + count);
      window.at += window.ahead;
      window.ahead = 0;
      window.pause(true);
    } while (from < dictionary.length);
    window.blockStart = window.at;
  }

  /** Changes how what follows is compressed. */
  setParameters(level: number, strategy: number): void {
    const wanted = level < 0 ? DEFAULT_LEVEL : level;
    const isOther = strategy !== this.#strategy || LEVELS[wanted - 1]?.isLazy !== LEVELS[this.#level - 1]?.isLazy;
    if (isOther && this.#lastFlush >= 0) this.write(new Uint8Array(0), BLOCK_FLUSH);
    if (this.#level === 0 && wanted > 0) this.#window.forget();
    this.#level = wanted;
    this.#strategy = strategy;
  }

  /** Takes all of `input`, up to the first `FINISH`. */
  write(input: Uint8Array, flush: number): void {
    const before = this.#lastFlush;
    this.#lastFlush = flush;
    if (input.length === 0 && flush !== FINISH && rank(flush) <= rank(before)) return;
    this.#compress(input, flush);
    if (flush === NO_FLUSH) return;
    if (flush === FINISH) {
      this.#endBlock(true);
      this.out.align();
      this.isFinished = true;
      return;
    }
    if (this.#hasOpenBlock) this.#endBlock(false);
    if (flush === PARTIAL_FLUSH) this.#blocks.emptyFixed();
    else if (flush !== BLOCK_FLUSH) this.#blocks.stored(new Uint8Array(0), false);
    if (flush === FULL_FLUSH) this.#window.forget();
    this.out.flush();
  }

  get #hasOpenBlock(): boolean {
    return this.#level === 0 ? this.#window.at > this.#window.blockStart : !this.#blocks.isEmpty;
  }

  #compress(input: Uint8Array, flush: number): void {
    const window = this.#window;
    const step = this.#step();
    const enough = this.#enoughAhead();
    let from = 0;
    for (;;) {
      if (window.ahead < enough) {
        from = window.fill(input, from);
        if (window.ahead < enough && flush === NO_FLUSH) break;
        if (window.ahead === 0) break;
      }
      if (step()) this.#endBlock(false);
    }
    if (flush === NO_FLUSH) return;
    if (this.#isLiteralHeld) this.#holdLiteral(false);
    window.pause(this.#strategy !== HUFFMAN_ONLY && this.#strategy !== RUNS_ONLY && this.#level > 0);
  }

  #endBlock(isLast: boolean): void {
    const { bytes, blockStart, at } = this.#window;
    if (this.#level === 0) this.#blocks.stored(bytes.subarray(blockStart, at), isLast);
    else {
      const source = blockStart >= 0 ? bytes.subarray(blockStart, at) : undefined;
      this.#blocks.end(source, isLast, this.#strategy === FIXED_CODES_ONLY);
    }
    this.#window.blockStart = at;
    this.out.flush();
  }

  /** How many bytes a step may look at. */
  #enoughAhead(): number {
    if (this.#level === 0 || this.#strategy === HUFFMAN_ONLY) return 1;
    return this.#strategy === RUNS_ONLY ? MAX_MATCH + 1 : ENOUGH_AHEAD;
  }

  /** What looks at the next bytes, and says whether the block is full. */
  #step(): () => boolean {
    if (this.#level === 0) return () => this.#store();
    if (this.#strategy === HUFFMAN_ONLY) return () => this.#passLiteral();
    if (this.#strategy === RUNS_ONLY) return () => this.#passRun();
    const search = LEVELS[this.#level - 1]!;
    return search.isLazy ? () => this.#passLazily(search) : () => this.#passEagerly(search);
  }

  /** Takes all that a block may hold. It ends as soon as the window could move over its beginning. */
  #store(): boolean {
    const window = this.#window;
    const count = Math.min(window.ahead, window.blockStart + LONGEST_STORED - window.at);
    window.at += count;
    window.ahead -= count;
    return window.at - window.blockStart >= window.reach;
  }

  #passLiteral(): boolean {
    const window = this.#window;
    window.ahead--;
    return this.#blocks.literal(window.bytes[window.at++]!);
  }

  #passRun(): boolean {
    const window = this.#window;
    const { bytes, at } = window;
    let length = 0;
    if (at > 0) while (length < Math.min(MAX_MATCH, window.ahead) && bytes[at + length] === bytes[at - 1]) length++;
    if (length < MIN_MATCH) return this.#passLiteral();
    window.at += length;
    window.ahead -= length;
    return this.#blocks.repetition(length, 1);
  }

  /** Takes each repetition as it is found. */
  #passEagerly(search: Level): boolean {
    const window = this.#window;
    const { at } = window;
    const place = window.ahead >= MIN_MATCH ? window.enter(at) : 0;
    const length = window.isInReach(place) ? window.longest(place, MIN_MATCH - 1, search) : 0;
    if (length < MIN_MATCH) return this.#passLiteral();
    window.ahead -= length;
    if (length <= search.most && window.ahead >= MIN_MATCH) {
      for (let next = at + 1; next < at + length; next++) window.enter(next);
      window.at += length;
    } else window.skipTo(at + length);
    return this.#blocks.repetition(length, at - window.found);
  }

  /** The repetition that begins a byte before, `MIN_MATCH - 1` for none, and whether that byte is not written yet. */
  #heldLength = MIN_MATCH - 1;
  #isLiteralHeld = false;

  /** Takes a repetition only where none that begins a byte later is longer. */
  #passLazily(search: Level): boolean {
    const window = this.#window;
    const place = window.ahead >= MIN_MATCH ? window.enter(window.at) : 0;
    const [heldLength, heldFound] = [this.#heldLength, window.found];
    let length = MIN_MATCH - 1;
    if (heldLength < search.most && window.isInReach(place)) {
      length = window.longest(place, heldLength, search);
      const isTooFar = length === MIN_MATCH && window.at - window.found > TOO_FAR;
      if (length <= 5 && (this.#strategy === FILTERED || isTooFar)) length = MIN_MATCH - 1;
    }
    if (heldLength < MIN_MATCH || length > heldLength) {
      this.#heldLength = length;
      // The block ends before the byte that is held from now on.
      if (this.#holdLiteral(true)) this.#endBlock(false);
      window.at++;
      window.ahead--;
      return false;
    }
    const distance = window.at - 1 - heldFound;
    const last = window.at + window.ahead - MIN_MATCH;
    window.ahead -= heldLength - 1;
    for (let count = heldLength - 2; count > 0; count--) if (++window.at <= last) window.enter(window.at);
    window.at++;
    this.#isLiteralHeld = false;
    this.#heldLength = MIN_MATCH - 1;
    return this.#blocks.repetition(heldLength, distance);
  }

  /** Writes the byte held back, if one is, and holds the next where `isNext`. */
  #holdLiteral(isNext: boolean): boolean {
    const isFull = this.#isLiteralHeld && this.#blocks.literal(this.#window.bytes[this.#window.at - 1]!);
    this.#isLiteralHeld = isNext;
    return isFull;
  }
}
