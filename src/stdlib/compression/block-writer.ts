// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Writes literals and repetitions as blocks of deflated data, each in the shortest of the three ways (RFC 1951 §3.2.3). */
import type { BitWriter } from "./bit-writer.js";
import { codeLengths } from "./code-lengths.js";
import {
  codesOf,
  DISTANCE_BITS,
  DISTANCES,
  DYNAMIC,
  END_OF_BLOCK,
  FIRST_LENGTH,
  FIXED,
  FIXED_DISTANCES,
  FIXED_LENGTHS,
  LENGTH_BITS,
  LEAST_RUNS,
  LENGTH_CODE_BITS,
  LENGTH_CODE_ORDER,
  LENGTHS,
  LITERALS,
  LONGEST_CODE,
  MANY_ZEROS,
  MIN_MATCH,
  REPEAT,
  STORED,
  ZEROS,
} from "./deflate-format.js";

/** The code of each value from `values[0]`, which `size` values need. */
function codeByValue(values: readonly number[], size: number): Uint8Array {
  const codes = new Uint8Array(size);
  for (let value = 0, code = 0; value < size; value++) {
    while (code + 1 < values.length && values[code + 1]! <= value + values[0]!) code++;
    codes[value] = code;
  }
  return codes;
}
const LENGTH_CODE = codeByValue(LENGTHS, 256);
const DISTANCE_CODE = codeByValue(DISTANCES, 32768);

const LONGEST_LENGTH_CODE = 7;
interface Codes {
  readonly lengths: Uint8Array;
  readonly codes: Uint16Array;
}
const withCodes = (lengths: Uint8Array): Codes => ({ lengths, codes: codesOf(lengths) });
const FIXED_CODES = { literals: withCodes(FIXED_LENGTHS), distances: withCodes(FIXED_DISTANCES) };

/** What the symbols of a kind need: each its code of `lengths` and the `extra` bits behind it. */
function cost(occurrences: Uint32Array, lengths: Uint8Array, extra: (symbol: number) => number): number {
  let bits = 0;
  for (let symbol = 0; symbol < occurrences.length; symbol++)
    if (occurrences[symbol]! > 0) bits += occurrences[symbol]! * (lengths[symbol]! + extra(symbol));
  return bits;
}
const literalExtra = (symbol: number) => LENGTH_BITS[symbol - FIRST_LENGTH] ?? 0;
const distanceExtra = (symbol: number) => DISTANCE_BITS[symbol]!;

/** `lengths` without the zeros at the end, but at least `least`. */
function used(lengths: Uint8Array, least: number): Uint8Array {
  let count = lengths.length;
  while (count > least && lengths[count - 1] === 0) count--;
  return lengths.subarray(0, count);
}

/** Code lengths as symbols of their own, each with what its extra bits say; the runs end where those of zlib end. */
function runs(lengths: Uint8Array): [symbol: number, extra: number][] {
  const found: [number, number][] = [];
  let before = -1;
  for (let at = 0; at < lengths.length; ) {
    const length = lengths[at]!;
    const isNew = length !== before;
    const most = length === 0 ? 138 : isNew ? 7 : 6;
    let count = 1;
    while (count < most && lengths[at + count] === length) count++;
    at += count;
    before = length;
    if (count < (length !== 0 && isNew ? 4 : 3)) while (count-- > 0) found.push([length, 0]);
    else {
      const isNamed = length !== 0 && isNew;
      if (isNamed) found.push([length, 0]);
      const symbol = length !== 0 ? REPEAT : count < LEAST_RUNS[MANY_ZEROS - REPEAT]! ? ZEROS : MANY_ZEROS;
      found.push([symbol, count - (isNamed ? 1 : 0) - LEAST_RUNS[symbol - REPEAT]!]);
    }
  }
  return found;
}

export class BlockWriter {
  readonly #out: BitWriter;
  readonly #lengths: Uint8Array;
  readonly #distances: Uint16Array;
  #count = 0;
  #literalCounts = new Uint32Array(LITERALS);
  #distanceCounts = new Uint32Array(DISTANCES.length);

  /** A block has less than `capacity` literals and repetitions. */
  constructor(out: BitWriter, capacity: number) {
    this.#out = out;
    this.#lengths = new Uint8Array(capacity);
    this.#distances = new Uint16Array(capacity);
  }

  get isEmpty(): boolean {
    return this.#count === 0;
  }

  /** Says whether the block is full, as `repetition` does. */
  literal(byte: number): boolean {
    this.#literalCounts[byte]!++;
    return this.#add(byte, 0);
  }

  repetition(length: number, distance: number): boolean {
    this.#literalCounts[FIRST_LENGTH + LENGTH_CODE[length - MIN_MATCH]!]!++;
    this.#distanceCounts[DISTANCE_CODE[distance - 1]!]!++;
    return this.#add(length - MIN_MATCH, distance);
  }

  #add(value: number, distance: number): boolean {
    this.#lengths[this.#count] = value;
    this.#distances[this.#count++] = distance;
    return this.#count === this.#lengths.length - 1;
  }

  /** Ends the block; `source` is what it stands for, where that is still there. */
  end(source: Uint8Array | undefined, isLast: boolean, isFixed: boolean): void {
    this.#literalCounts[END_OF_BLOCK] = 1;
    const literals = codeLengths(this.#literalCounts, LONGEST_CODE);
    const distances = codeLengths(this.#distanceCounts, LONGEST_CODE);
    const symbolBits = (forLiterals: Uint8Array, forDistances: Uint8Array) =>
      cost(this.#literalCounts, forLiterals, literalExtra) + cost(this.#distanceCounts, forDistances, distanceExtra);
    const head = new DynamicHead(used(literals, FIRST_LENGTH), used(distances, 1));
    const bytes = (bits: number) => (bits + 3 + 7) >>> 3;
    const fixed = bytes(symbolBits(FIXED_LENGTHS, FIXED_DISTANCES));
    const dynamic = bytes(symbolBits(literals, distances) + head.bits);
    const isBestFixed = isFixed || fixed <= dynamic;
    if (source && source.length + 4 <= (isBestFixed ? fixed : dynamic)) this.stored(source, isLast);
    else {
      this.#begin(isBestFixed ? FIXED : DYNAMIC, isLast);
      if (!isBestFixed) head.write(this.#out);
      if (isBestFixed) this.#symbols(FIXED_CODES.literals, FIXED_CODES.distances);
      else this.#symbols(withCodes(literals), withCodes(distances));
    }
    this.#count = 0;
    this.#literalCounts.fill(0);
    this.#distanceCounts.fill(0);
  }

  #begin(kind: number, isLast: boolean): void {
    this.#out.bits(kind * 2 + (isLast ? 1 : 0), 3);
  }

  stored(source: Uint8Array, isLast: boolean): void {
    this.#begin(STORED, isLast);
    this.#out.align();
    this.#out.bits(source.length, 16);
    this.#out.bits(~source.length & 0xffff, 16);
    this.#out.bytes(source);
  }

  /** An empty block of ten bits, behind which a reader has all that came before. */
  emptyFixed(): void {
    this.#begin(FIXED, false);
    this.#out.bits(0, FIXED_LENGTHS[END_OF_BLOCK]!);
    this.#out.flush();
  }

  #symbols(literals: Codes, distances: Codes): void {
    const out = this.#out;
    const write = ({ codes, lengths }: Codes, symbol: number) => out.bits(codes[symbol]!, lengths[symbol]!);
    for (let index = 0; index < this.#count; index++) {
      const value = this.#lengths[index]!;
      const distance = this.#distances[index]!;
      if (distance === 0) write(literals, value);
      else {
        const lengthCode = LENGTH_CODE[value]!;
        write(literals, FIRST_LENGTH + lengthCode);
        out.bits(value + MIN_MATCH - LENGTHS[lengthCode]!, LENGTH_BITS[lengthCode]!);
        const distanceCode = DISTANCE_CODE[distance - 1]!;
        write(distances, distanceCode);
        out.bits(distance - DISTANCES[distanceCode]!, DISTANCE_BITS[distanceCode]!);
      }
    }
    write(literals, END_OF_BLOCK);
  }
}

/** The codes of a dynamic block, as it names them ahead of its symbols (RFC 1951 §3.2.7). */
class DynamicHead {
  readonly bits: number;
  readonly #counts: readonly [literals: number, distances: number, lengthCodes: number];
  readonly #runs: readonly [number, number][];
  readonly #lengths: Uint8Array;

  constructor(literals: Uint8Array, distances: Uint8Array) {
    this.#runs = [...runs(literals), ...runs(distances)];
    const occurrences = new Uint32Array(LENGTH_CODE_ORDER.length);
    for (const [symbol] of this.#runs) occurrences[symbol]!++;
    this.#lengths = codeLengths(occurrences, LONGEST_LENGTH_CODE);
    let named = LENGTH_CODE_ORDER.length;
    while (named > 4 && this.#lengths[LENGTH_CODE_ORDER[named - 1]!] === 0) named--;
    this.#counts = [literals.length, distances.length, named];
    this.bits = 5 + 5 + 4 + 3 * named + cost(occurrences, this.#lengths, (code) => LENGTH_CODE_BITS[code]!);
  }

  write(out: BitWriter): void {
    const [literals, distances, named] = this.#counts;
    out.bits(literals - FIRST_LENGTH, 5);
    out.bits(distances - 1, 5);
    out.bits(named - 4, 4);
    for (const code of LENGTH_CODE_ORDER.slice(0, named)) out.bits(this.#lengths[code]!, 3);
    const codes = codesOf(this.#lengths);
    for (const [symbol, extra] of this.#runs) {
      out.bits(codes[symbol]!, this.#lengths[symbol]!);
      out.bits(extra, LENGTH_CODE_BITS[symbol]!);
    }
  }
}
