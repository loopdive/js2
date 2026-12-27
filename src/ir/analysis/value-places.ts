// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9921) Where the code writer computes each value of a function: at its use, or where the IR defines it, with a local
 * that keeps it. Everything here is a column with one number for each value or row of the packed function.
 */
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { askedByPart } from "../packed/by-part.js";
import { Part } from "../packed/fixed-parts.js";
import { entryUseCount, loopBuffersOf } from "../packed/regions.js";
import { RowEffects } from "../packed/row-effects.js";
import { changesAnything, effectsArePure } from "./effects.js";

/** What happens to a value. All from `kept` on have a local, and all from `stored` on run where they are defined. */
export const Place = {
  /** It is computed at each use, on the stack. Nothing happens for a value without a use. */
  atUse: 0,
  /** It is computed at the first use, which keeps it for the others. */
  kept: 1,
  /** It is computed where it is defined. */
  stored: 2,
} as const;

/** Uses in more than one region, or by a loop as its condition, which the loop reads behind the buffer. */
const NO_SINGLE_REGION = -2;

const isConstant = askedByPart((instr) => instr.kind === "const");
const isLoopParam = askedByPart((instr) => instr.kind === "loop.param");
const callsClosure = askedByPart((instr) => instr.kind === "closure.call");

/**
 * A region is a block, by its number, or a nested buffer: the count of blocks plus its place in `firsts`. Its rows are
 * linked by `next`.
 */
export class ValuePlaces {
  readonly effects: RowEffects;
  /** One of `Place` for each value. */
  readonly place: Uint8Array;
  /** The row that defines each value; `NONE` for a parameter. */
  readonly definition: Int32Array;
  readonly useCount: Int32Array;
  /** The region of all uses of a value. */
  readonly useRegion: Int32Array;
  /** The row that uses the value last, or `NONE` for the end of the region. */
  readonly user: Int32Array;
  /** The region each row stands in. */
  readonly region: Int32Array;

  constructor(
    readonly packed: PackedFunction,
    readonly name: string,
  ) {
    const { valueRange, instrCount } = packed;
    this.effects = new RowEffects(packed);
    this.place = new Uint8Array(valueRange);
    this.definition = new Int32Array(valueRange).fill(NONE);
    this.useCount = new Int32Array(valueRange);
    this.useRegion = new Int32Array(valueRange).fill(NONE);
    this.user = new Int32Array(valueRange).fill(NONE);
    this.region = new Int32Array(instrCount);
    for (let block = 0; block < packed.blockCount; block++) {
      this.#readRegion(packed.blockFirst[block]!, block);
      const uses = packed.blockUses[block]!;
      this.#use(uses, uses + packed.blockUseCount[block]!, block, NONE);
    }
    for (let block = 0; block < packed.blockCount; block++) this.#placeRegion(packed.blockFirst[block]!, block);
  }

  isNested(region: number): boolean {
    return region >= this.packed.blockCount;
  }

  /** Whether `row` runs where it stands and not at the use of its value. */
  runsInPlace(row: number): boolean {
    const value = this.packed.result[row]!;
    return value === NONE || this.place[value] === Place.stored || this.isDropped(row, value);
  }

  /** Whether nothing reads the value of `row`, which has to run all the same. */
  isDropped(row: number, value: number): boolean {
    return this.useCount[value] === 0 && changesAnything(this.effects.of(row));
  }

  #readRegion(first: number, region: number): void {
    const { packed } = this;
    for (let row = first; row !== NONE; row = packed.next[row]!) {
      this.region[row] = region;
      const value = packed.result[row]!;
      if (value !== NONE) this.#define(value, row);
      const uses = packed.uses[row]!;
      this.#use(uses, uses + entryUseCount(packed, row), region, row);
      // The closure is pushed twice: as the argument `__self`, and to read the function from. It needs a local, or
      // what computes it would run twice.
      if (callsClosure(packed, row)) this.#use(uses, uses + 1, region, row);
      if (packed.flagsOf(row) & Part.holdsBuffers) this.#readBuffers(row);
    }
  }

  #define(value: number, row: number): void {
    if (this.definition[value] !== NONE) throw new Error(`ir/lower: duplicate SSA def for ${value} in ${this.name}`);
    this.definition[value] = row;
  }

  #readBuffers(row: number): void {
    const { packed } = this;
    const start = packed.buffers[row]!;
    const regions = packed.blockCount + start;
    for (let buffer = 0; buffer < packed.bufferCount[row]!; buffer++)
      this.#readRegion(packed.firsts[start + buffer]!, regions + buffer);
    const uses = packed.uses[row]!;
    const results = uses + entryUseCount(packed, row);
    if (packed.flagsOf(row) & Part.isIf) {
      this.#use(results, results + 1, regions, NONE);
      this.#use(results + 1, results + 2, regions + 1, NONE);
      return;
    }
    const loop = loopBuffersOf(packed, row);
    if (loop === null) return;
    this.#use(results, results + 1, NO_SINGLE_REGION, NONE);
    this.#use(results + 1, uses + packed.useCount[row]!, regions + loop.latch, NONE);
  }

  /** Counts the operands from `start` to `end` as uses by the row `user`, or at the end of `region`. */
  #use(start: number, end: number, region: number, user: number): void {
    for (let use = start; use < end; use++) {
      const value = this.packed.operands[use]!;
      const before = this.useCount[value]!++;
      this.useRegion[value] = before === 0 || this.useRegion[value] === region ? region : NO_SINGLE_REGION;
      this.user[value] = user;
    }
  }

  #placeRegion(first: number, block: number): void {
    const { packed } = this;
    for (let row = first; row !== NONE; row = packed.next[row]!) {
      const value = packed.result[row]!;
      if (value !== NONE) this.place[value] = this.#placeOf(value, row, block);
      const start = packed.buffers[row]!;
      const end = start + packed.bufferCount[row]!;
      for (let buffer = start; buffer < end; buffer++) this.#placeRegion(packed.firsts[buffer]!, block);
    }
  }

  /** Where the value of `row`, which stands in `block`, is computed if nothing gets in the way. */
  #placeOf(value: number, row: number, block: number): number {
    // A loop writes its parameters, whoever reads them.
    if (isLoopParam(this.packed, row)) return Place.stored;
    const uses = this.useCount[value]!;
    // A constant costs no more than the read of a local.
    if (uses === 0 || isConstant(this.packed, row)) return Place.atUse;
    if (this.#isStored(value, row, block)) return Place.stored;
    return uses > 1 ? Place.kept : Place.atUse;
  }

  /**
   * A loop may run a use in one of its buffers again, and an arm may not run it at all, so a value that a nested region
   * reads is stored, as is one that another block reads. Within one nested region a pure value with one use stays on
   * the stack: nothing sees when it is computed. One that is not pure is stored even if only its block reads it (a
   * binding that a `try` initializes): the schedule of the block orders only the rows of the block itself, and would
   * let it run behind the writes that follow it in its buffer.
   */
  #isStored(value: number, row: number, block: number): boolean {
    const used = this.useRegion[value]!;
    const defined = this.region[row]!;
    if (defined === block) return used !== block;
    if (!effectsArePure(this.effects.of(row))) return true;
    return used === defined ? this.useCount[value]! > 1 : used !== block;
  }
}
