// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads deflated data (RFC 1951) that comes in parts, into places that may be too small for all of it. */
import type { BitReader } from "./bit-reader.js";
import { DataError } from "./data-error.js";
import {
  DISTANCE_BITS,
  DISTANCES,
  DYNAMIC,
  END_OF_BLOCK,
  FIRST_LENGTH,
  FIXED_DISTANCES,
  FIXED_LENGTHS,
  LENGTH_BITS,
  LEAST_RUNS,
  LENGTH_CODE_BITS,
  LENGTH_CODE_ORDER,
  LENGTHS,
  LITERALS,
  REPEAT,
  STORED,
} from "./deflate-format.js";
import { HuffmanReader, NO_SYMBOL, WAITING } from "./huffman-reader.js";

function fail(reason: string): never {
  throw new DataError(reason);
}

interface Codes {
  readonly literals: HuffmanReader;
  readonly distances: HuffmanReader;
}
let fixedCodes: Codes | undefined;

/** A code may leave bits unused only where it has a single symbol of one bit, or none. */
const isIncomplete = ({ unused, size }: HuffmanReader): boolean =>
  unused > 0 && size > 0 && !(size === 1 && unused === 1 << 14);

/** Of the first `count` lengths those of the literals, of the others those of the distances. */
function codesFrom(lengths: Uint8Array, count: number): Codes {
  if (lengths[END_OF_BLOCK] === 0) fail("invalid code -- missing end-of-block");
  const literals = new HuffmanReader(lengths.subarray(0, count));
  if (literals.unused < 0 || isIncomplete(literals)) fail("invalid literal/lengths set");
  const distances = new HuffmanReader(lengths.subarray(count));
  if (distances.unused < 0 || isIncomplete(distances)) fail("invalid distances set");
  return { literals, distances };
}

/** What is read next. Each answers whether it got on; what it read it does not read again. */
type Step = (bits: BitReader) => boolean;

export class Inflater {
  /** The bytes a repetition may reach back to, in a ring. */
  readonly #history: Uint8Array;
  #total = 0;
  #output: Uint8Array = new Uint8Array(0);
  #written = 0;
  #isLast = false;
  isFinished = false;
  #step: Step;

  constructor(windowBits: number) {
    this.#history = new Uint8Array(1 << windowBits);
    this.#step = this.#block;
  }

  setDictionary(dictionary: Uint8Array): void {
    this.#remember(dictionary);
    this.#total += dictionary.length;
  }

  /** Fills `output` as far as the bits go, and says how many bytes it got. */
  read(bits: BitReader, output: Uint8Array): number {
    this.#output = output;
    this.#written = 0;
    try {
      while (!this.isFinished && this.#step(bits));
    } finally {
      this.#remember(output.subarray(0, this.#written));
      this.#total += this.#written;
      this.#output = new Uint8Array(0);
    }
    return this.#written;
  }

  #remember(bytes: Uint8Array): void {
    const history = this.#history;
    const kept = bytes.subarray(Math.max(bytes.length - history.length, 0));
    const from = (this.#total + bytes.length - kept.length) % history.length;
    const first = kept.subarray(0, history.length - from);
    history.set(first, from);
    history.set(kept.subarray(first.length), 0);
  }

  readonly #block: Step = (bits) => {
    if (this.#isLast) {
      this.isFinished = true;
      return true;
    }
    if (!bits.has(3)) return false;
    this.#isLast = bits.take(1) === 1;
    const kind = bits.take(2);
    if (kind > DYNAMIC) fail("invalid block type");
    if (kind === STORED) {
      bits.align();
      this.#step = this.#storedLength;
    } else if (kind === DYNAMIC) this.#step = this.#counts;
    else {
      fixedCodes ??= { literals: new HuffmanReader(FIXED_LENGTHS), distances: new HuffmanReader(FIXED_DISTANCES) };
      this.#codes = fixedCodes;
      this.#step = this.#symbols;
    }
    return true;
  };

  readonly #storedLength: Step = (bits) => {
    if (!bits.has(16)) return false;
    const length = bits.take(16);
    this.#step = (more) => {
      if (!more.has(16)) return false;
      if (more.take(16) !== (~length & 0xffff)) fail("invalid stored block lengths");
      this.#step = this.#stored(length);
      return true;
    };
    return true;
  };

  #stored(length: number): Step {
    let left = length;
    return (bits) => {
      // Behind the lengths no more than whole bytes are held.
      for (; left > 0 && bits.count > 0 && this.#written < this.#output.length; left--)
        this.#output[this.#written++] = bits.take(8);
      if (bits.count === 0) {
        const count = bits.copy(this.#output.subarray(this.#written, this.#written + left));
        this.#written += count;
        left -= count;
      }
      if (left > 0) return false;
      this.#step = this.#block;
      return true;
    };
  }

  readonly #counts: Step = (bits) => {
    if (!bits.has(14)) return false;
    const literals = bits.take(5) + FIRST_LENGTH;
    const distances = bits.take(5) + 1;
    const named = bits.take(4) + 4;
    if (literals > LITERALS || distances > DISTANCES.length) fail("too many length or distance symbols");
    this.#step = this.#lengthCodes(literals, distances, named);
    return true;
  };

  #lengthCodes(literals: number, distances: number, named: number): Step {
    const lengths = new Uint8Array(LENGTH_CODE_ORDER.length);
    let at = 0;
    return (bits) => {
      for (; at < named; at++) {
        if (!bits.has(3)) return false;
        lengths[LENGTH_CODE_ORDER[at]!] = bits.take(3);
      }
      const codes = new HuffmanReader(lengths);
      if (codes.unused < 0 || (codes.unused > 0 && codes.size > 0)) fail("invalid code lengths set");
      this.#step = this.#codeLengths(codes, literals, distances);
      return true;
    };
  }

  #codeLengths(codes: HuffmanReader, literals: number, distances: number): Step {
    const lengths = new Uint8Array(literals + distances);
    let at = 0;
    /** A symbol whose extra bits are still to come. */
    let open = WAITING;
    return (bits) => {
      while (at < lengths.length) {
        const symbol = open === WAITING ? codes.next(bits) : open;
        open = WAITING;
        if (symbol === WAITING) return false;
        if (symbol < REPEAT) {
          // Without any code each bit stands for a length of 0, as in zlib.
          lengths[at++] = Math.max(symbol, 0);
          continue;
        }
        const extra = LENGTH_CODE_BITS[symbol]!;
        if (!bits.has(extra)) {
          open = symbol;
          return false;
        }
        const count = LEAST_RUNS[symbol - REPEAT]! + bits.take(extra);
        if ((symbol === REPEAT && at === 0) || at + count > lengths.length) fail("invalid bit length repeat");
        if (symbol === REPEAT) lengths.fill(lengths[at - 1]!, at, at + count);
        at += count;
      }
      this.#codes = codesFrom(lengths, literals);
      this.#step = this.#symbols;
      return true;
    };
  }

  /** The codes of the block, a byte without room, and the repetition that is read or written. */
  #codes: Codes | undefined;
  #byte = WAITING;
  #lengthCode = 0;
  #length = 0;
  #distanceCode = WAITING;
  #distance = 0;

  readonly #symbols: Step = (bits) => {
    const { literals } = this.#codes!;
    for (;;) {
      const symbol = this.#byte === WAITING ? literals.next(bits) : this.#byte;
      if (symbol === WAITING) return false;
      if (symbol >= END_OF_BLOCK) {
        this.#lengthCode = symbol - FIRST_LENGTH;
        this.#step = symbol === END_OF_BLOCK ? this.#block : this.#repetition;
        return true;
      }
      if (symbol === NO_SYMBOL) fail("invalid literal/length code");
      this.#byte = this.#written < this.#output.length ? WAITING : symbol;
      if (this.#byte !== WAITING) return false;
      this.#output[this.#written++] = symbol;
    }
  };

  readonly #repetition: Step = (bits) => {
    if (this.#length === 0) {
      const extra = LENGTH_BITS[this.#lengthCode] ?? fail("invalid literal/length code");
      if (!bits.has(extra)) return false;
      this.#length = LENGTHS[this.#lengthCode]! + bits.take(extra);
    }
    if (this.#distance === 0) {
      if (this.#distanceCode === WAITING) this.#distanceCode = this.#codes!.distances.next(bits);
      if (this.#distanceCode === WAITING) return false;
      const extra = DISTANCE_BITS[this.#distanceCode] ?? fail("invalid distance code");
      if (!bits.has(extra)) return false;
      this.#distance = DISTANCES[this.#distanceCode]! + bits.take(extra);
      this.#distanceCode = WAITING;
    }
    if (this.#written === this.#output.length) return false;
    // As in zlib, what is still in the output can be repeated from farther away than the window reaches.
    if (this.#distance - this.#written > Math.min(this.#total, this.#history.length))
      fail("invalid distance too far back");
    this.#length -= this.#repeat(this.#length, this.#distance);
    if (this.#length > 0) return false;
    this.#distance = 0;
    this.#step = this.#symbols;
    return true;
  };

  /** Writes as many of `length` bytes from `distance` bytes back as there is room for, and says how many. */
  #repeat(length: number, distance: number): number {
    const [output, history] = [this.#output, this.#history];
    const count = Math.min(length, output.length - this.#written);
    for (let left = count; left > 0; left--) {
      const from = this.#written - distance;
      output[this.#written++] = from >= 0 ? output[from]! : history[(this.#total + from) % history.length]!;
    }
    return count;
  }
}
