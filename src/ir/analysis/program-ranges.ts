// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which integers the globals, the number buffers, the parameters and the results of a program can hold.
 *
 * Every write to a global or a buffer is an instruction of some function, so a place holds the union of what is written
 * to it, and what it starts with. A parameter gets the arguments of the calls, and a result what the function returns
 * (#8963), as far as all callers are known. A value that is written may rest on the place itself, or on another one: the
 * fixpoint of `IntegerRanges` goes on through the whole program. A function runs again when a place it reads has grown.
 *
 * Only a function that uses such a place takes part (#9459). The ranges of any other one follow from its own body: they
 * are found when its turn comes, and dropped after it.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import {
  type IrFunction,
  type IrInstr,
  type IrInstrBufferGet,
  type IrInstrGlobalGet,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import { BUFFER_LAYOUTS, type IrNumberBuffer } from "../core/number-buffers.js";
import { asVal } from "../core/types.js";
import { int32Range, uint32Range, withoutNaN, type IntegerRange } from "./integer-range.js";
import { functionsWithKnownCallers } from "./known-callers.js";
import {
  globalsReadOnceWritten,
  placesOfHost,
  parameterPlace,
  placeReadBy,
  placesReturnedTo,
  placesWrittenBy,
  resultPlace,
  type KnownFunctions,
  type PlaceKey,
  type PlaceWrite,
} from "./number-places.js";
import { INT32 } from "./operator-ranges.js";
import { RangeJoin, unionOfFound, type Found } from "./range-join.js";
import { IntegerRanges, type ProgramPlaces } from "./value-ranges.js";
import { ProgramZeros } from "./zero-signs.js";

interface Place {
  readonly join: RangeJoin;
  /** Absent for a parameter and a result, and where nobody sees it. */
  readonly initial?: Found;
  /** Present for a buffer. */
  readonly buffer?: IrNumberBuffer;
  /** What each function writes to it. */
  readonly writes: Map<IntegerRanges, IrValueId[]>;
  readonly readers: Set<IntegerRanges>;
}

/** The integers of an f64 that a function gets or returns, if it is always one. */
interface CallRanges {
  readonly parameters: readonly (IntegerRange | undefined)[];
  readonly result: IntegerRange | undefined;
}

/** Through how many arguments and results in a row a smaller range is followed. */
const MAX_HANDOVERS = 6;

export class ProgramRanges {
  private readonly known: KnownFunctions;
  /** A parameter or a result has one if it is an f64. */
  private readonly places = new Map<PlaceKey, Place>();
  private readonly startsUnseen: ReadonlySet<PlaceKey>;
  private readonly ofHost: ReadonlySet<PlaceKey>;
  private readonly zeros: ProgramZeros;
  private readonly functions = new Map<IrFunction, IntegerRanges>();
  private readonly written = new Map<IntegerRanges, Set<Place>>();

  /** The host reads and writes the `exported` globals too, so nothing is known of what they hold. */
  constructor(functions: readonly IrFunction[], exported: ReadonlySet<string> = new Set()) {
    this.known = functionsWithKnownCallers(functions);
    for (const { unitId, params, resultTypes } of this.known.values()) {
      for (const [index, { type }] of params.entries()) this.addNumber(parameterPlace(unitId, index), [type]);
      this.addNumber(resultPlace(unitId), resultTypes);
    }
    this.startsUnseen = globalsReadOnceWritten(functions);
    this.ofHost = placesOfHost(functions, exported);
    this.zeros = new ProgramZeros(functions, this.known, this.ofHost);
    for (const fn of functions) forEachBodyInstruction(fn, (instr) => this.addStorage(instr));
    for (const fn of functions) this.addSharing(fn);
    const waiting = new Set(this.functions.values());
    for (const ranges of waiting) {
      waiting.delete(ranges);
      ranges.grow();
      for (const place of this.written.get(ranges)!)
        if (place.join.update(writtenBy(ranges, place), true)) for (const reader of place.readers) waiting.add(reader);
    }
    // First the counters and what is computed from them, then the places that hold it, then their readers.
    const places = [...new Set([...this.written.values()].flatMap((written) => [...written]))];
    for (const ranges of this.functions.values()) ranges.narrow();
    for (let handovers = 0; handovers < MAX_HANDOVERS; handovers++) {
      const readers = new Set(places.filter(takesOver).flatMap((place) => [...place.readers]));
      for (const ranges of readers) ranges.narrow();
    }
  }

  /** The ranges of a function of the program. */
  rangesOf(fn: IrFunction): IntegerRanges {
    const shared = this.functions.get(fn);
    if (shared) return shared;
    const own = new IntegerRanges(fn, this.placesOf(fn));
    own.grow();
    // As often as a shared one: the second call goes on where the first ran out of rounds.
    own.narrow();
    own.narrow();
    return own;
  }

  /** The integers that a function gets and returns, if all its callers are known. */
  callRangesOf(unitId: IrUnitId): CallRanges | undefined {
    const fn = this.known.get(unitId);
    const rangeOf = (place: PlaceKey): IntegerRange | undefined => withoutNaN(this.places.get(place)?.join.found);
    return (
      fn && {
        parameters: fn.params.map((_, index) => rangeOf(parameterPlace(unitId, index))),
        result: rangeOf(resultPlace(unitId)),
      }
    );
  }

  /** The ranges of a function of the program that has been narrowed: an argument or a result that is a word is an i32. */
  rangesOfNarrowed(fn: IrFunction): IntegerRanges {
    const asInt32 = (found: Found | undefined): Found | undefined =>
      found && !found.orNaN && uint32Range(found) && !int32Range(found) ? INT32 : found;
    const { parameter, result, ...others } = this.placesOf(fn);
    const ranges = new IntegerRanges(fn, {
      ...others,
      parameter: (index) => asInt32(parameter(index)),
      result: (call) => asInt32(result(call)),
    });
    ranges.grow();
    ranges.narrow();
    return ranges;
  }

  private placesOf(fn: IrFunction): ProgramPlaces {
    const heldBy = (key: PlaceKey | undefined): Found | undefined => {
      const place = key === undefined ? undefined : this.places.get(key);
      return place ? place.join.found : null;
    };
    return {
      stored: (read) => heldBy(placeReadBy(read, this.known)),
      parameter: (index) => heldBy(parameterPlace(fn.unitId, index)),
      result: (call) => heldBy(placeReadBy(call, this.known)),
      areZerosAlike: this.zeros.of(fn),
    };
  }

  private addSharing(fn: IrFunction): void {
    const { known, places } = this;
    const read = new Set<Place>();
    const written = new Map<Place, IrValueId[]>();
    const addRead = (key: PlaceKey | undefined): void => {
      const place = key === undefined ? undefined : places.get(key);
      if (place) read.add(place);
    };
    const addWrite = ([key, value]: PlaceWrite): void => {
      const place = places.get(key);
      if (place) written.set(place, [...(written.get(place) ?? []), value]);
    };
    forEachBodyInstruction(fn, (instr) => {
      addRead(placeReadBy(instr, known));
      placesWrittenBy(instr, fn.unitId, known).forEach(addWrite);
    });
    placesReturnedTo(fn, known).forEach(addWrite);
    for (const index of fn.params.keys()) addRead(parameterPlace(fn.unitId, index));
    if (read.size === 0 && written.size === 0) return;
    const ranges = new IntegerRanges(fn, this.placesOf(fn));
    for (const place of read) place.readers.add(ranges);
    for (const [place, values] of written) place.writes.set(ranges, values);
    this.functions.set(fn, ranges);
    this.written.set(ranges, new Set(written.keys()));
  }

  private addNumber(key: PlaceKey, types: readonly IrType[]): void {
    if (types.length === 1 && asVal(types[0]!)?.kind === "f64") this.places.set(key, newPlace());
  }

  /**
   * A global or a buffer, which holds something before the first write. What is never read as a number is no place: nothing
   * rests on it.
   */
  private addStorage(instr: IrInstr): void {
    const key = isNumberRead(instr) ? placeReadBy(instr, this.known) : undefined;
    if (key === undefined || this.places.has(key) || this.ofHost.has(key)) return;
    const buffer = "buffer" in instr ? instr.buffer : undefined;
    const start = initialRange(buffer);
    this.places.set(key, newPlace(this.startsUnseen.has(key) ? undefined : start, buffer));
  }
}

function isNumberRead(instr: IrInstr): instr is IrInstrGlobalGet | IrInstrBufferGet {
  if (instr.kind === "buffer.get") return true;
  const type = instr.kind === "global.get" && instr.resultType && asVal(instr.resultType);
  return !!type && (type.kind === "f64" || type.kind === "i32");
}

function newPlace(initial?: Found, buffer?: IrNumberBuffer): Place {
  const join = new RangeJoin();
  join.update(initial, true);
  return { join, initial, buffer, writes: new Map(), readers: new Set() };
}

/** What the function of `ranges` writes to a place. */
function writtenBy(ranges: IntegerRanges, { writes, buffer }: Place): Found | undefined {
  const written = writes.get(ranges)!.map((value) => {
    const found = ranges.found(value);
    return buffer ? storedRange(buffer, found) : found;
  });
  return unionOfFound(written);
}

/** Gives `place` what all functions write to it by now. Answers whether that is less than before. */
function takesOver(place: Place): boolean {
  const written = [...place.writes.keys()].map((ranges) => writtenBy(ranges, place));
  return place.join.update(unionOfFound([place.initial, ...written]), false);
}

const ZERO: Found = { min: 0, max: 0 };

function initialRange(buffer: IrNumberBuffer | undefined): Found {
  // What is stored through the value of a buffer is not known here.
  if (buffer?.isValue) return storedRange(buffer, null)!;
  return buffer?.contents ? storedRange(buffer, contentsRange(buffer.contents))! : ZERO;
}

function contentsRange(contents: readonly number[]): Found {
  const areIntegers = contents.every((value) => Number.isSafeInteger(value) && !Object.is(value, -0));
  return areIntegers ? { min: Math.min(...contents), max: Math.max(...contents) } : null;
}

/** What an integer element can hold: a packed one is read with its upper bits zero. */
const ELEMENT_RANGES: ReadonlyMap<string, IntegerRange> = new Map([
  ["i8", { min: 0, max: 0xff }],
  ["i16", { min: 0, max: 0xffff }],
  ["i32", INT32],
]);

/** What a read answers for an element that got `value`: an integer one keeps the low bits of a number it cannot hold. */
function storedRange({ element }: IrNumberBuffer, value: Found | undefined): Found | undefined {
  if (value === undefined) return undefined;
  const { storage } = BUFFER_LAYOUTS[element];
  const whole = ELEMENT_RANGES.get(storage);
  if (!whole) return storage === "f64" ? value : null;
  // NaN becomes 0 here.
  return value && !value.orNaN && value.min >= whole.min && value.max <= whole.max ? value : whole;
}
