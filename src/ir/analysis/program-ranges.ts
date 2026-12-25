// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which integers the globals, the number buffers, the parameters and the results of a program can hold.
 *
 * Every write to a global or a buffer is an instruction of some function, so a place holds the union of what is written
 * to it, and what it starts with. A parameter gets the arguments of the calls, and a result what the function returns
 * (#8963), as far as all callers are known. A value that is written may rest on the place itself, or on another one: the
 * fixpoint of `IntegerRanges` goes on through the whole program. A function runs again when a place it reads has grown.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import {
  type IrFunction,
  type IrInstr,
  type IrInstrBufferGet,
  type IrInstrBufferSet,
  type IrInstrCall,
  type IrInstrGlobalGet,
  type IrInstrGlobalSet,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import { BUFFER_LAYOUTS, type IrNumberBuffer } from "../core/number-buffers.js";
import { asVal } from "../core/types.js";
import { int32Range, uint32Range, withoutNaN, type IntegerRange } from "./integer-range.js";
import { functionsWithKnownCallers, ofCallee } from "./known-callers.js";
import { INT32 } from "./operator-ranges.js";
import { RangeJoin, unionOfFound, type Found } from "./range-join.js";
import { IntegerRanges, type ProgramPlaces } from "./value-ranges.js";
import { ProgramZeros } from "./zero-signs.js";

type StorageAccess = IrInstrGlobalGet | IrInstrGlobalSet | IrInstrBufferGet | IrInstrBufferSet;

interface Place {
  readonly join: RangeJoin;
  /** Absent for a parameter and a result. */
  readonly initial?: Found;
  /** Present for a buffer. */
  readonly buffer?: IrNumberBuffer;
  /** What each function writes to it. */
  readonly writes: Map<IntegerRanges, IrValueId[]>;
  readonly readers: Set<IntegerRanges>;
}

/** The places of a function whose callers are all known, for each f64 that it gets or returns. */
interface CallPlaces {
  readonly parameters: readonly (Place | undefined)[];
  readonly result: Place | undefined;
}

/** The integers of an f64 that a function gets or returns, if it is always one. */
interface CallRanges {
  readonly parameters: readonly (IntegerRange | undefined)[];
  readonly result: IntegerRange | undefined;
}

/** Through how many arguments and results in a row a smaller range is followed. */
const MAX_HANDOVERS = 6;

export class ProgramRanges {
  private readonly storage = new Map<string, Place>();
  private readonly calls: ReadonlyMap<IrUnitId, CallPlaces>;
  private readonly zeros: ProgramZeros;
  private readonly functions = new Map<IrFunction, IntegerRanges>();
  private readonly written = new Map<IntegerRanges, Set<Place>>();

  constructor(functions: readonly IrFunction[]) {
    this.calls = new Map(
      [...functionsWithKnownCallers(functions)].map(([unitId, { params, resultTypes }]) => [
        unitId,
        {
          parameters: params.map(({ type }) => numberPlace([type])),
          result: numberPlace(resultTypes),
        },
      ]),
    );
    this.zeros = new ProgramZeros(functions, this.calls);
    for (const fn of functions) this.addFunction(fn);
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
    return this.functions.get(fn)!;
  }

  /** The integers that a function gets and returns, if all its callers are known. */
  callRangesOf(unitId: IrUnitId): CallRanges | undefined {
    const places = this.calls.get(unitId);
    const rangeOf = (place: Place | undefined): IntegerRange | undefined => withoutNaN(place?.join.found);
    return places && { parameters: places.parameters.map(rangeOf), result: rangeOf(places.result) };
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
    const own = this.calls.get(fn.unitId);
    const heldBy = (place: Place | undefined): Found | undefined => (place ? place.join.found : null);
    return {
      stored: (read) => heldBy(this.storageOf(read)),
      parameter: (index) => heldBy(own?.parameters[index]),
      result: (call) => heldBy(ofCallee(this.calls, call)?.result),
      areZerosAlike: this.zeros.of(fn),
    };
  }

  private addFunction(fn: IrFunction): void {
    const own = this.calls.get(fn.unitId);
    const ranges = new IntegerRanges(fn, this.placesOf(fn));
    const written = new Set<Place>();
    const write = (place: Place | undefined, value: IrValueId): void => {
      if (!place) return;
      const values = place.writes.get(ranges);
      if (values) values.push(value);
      else place.writes.set(ranges, [value]);
      written.add(place);
    };
    const visit = (instr: IrInstr): void => {
      if (instr.kind === "global.get" || instr.kind === "buffer.get") {
        this.storageOf(instr)?.readers.add(ranges);
      } else if (instr.kind === "global.set") {
        write(this.storageOf(instr), instr.value);
      } else if (instr.kind === "buffer.set") {
        write(this.storageOf(instr), instr.newValue);
      } else if (instr.kind === "call") {
        const callee = ofCallee(this.calls, instr);
        callee?.result?.readers.add(ranges);
        for (const [index, arg] of instr.args.entries()) write(callee?.parameters[index], arg);
      } else if (instr.kind === "early.return" && instr.value !== null) {
        write(own?.result, instr.value);
      }
    };
    forEachBodyInstruction(fn, visit);
    for (const { terminator } of fn.blocks)
      if (terminator.kind === "return") for (const value of terminator.values) write(own?.result, value);
    for (const place of own?.parameters ?? []) place?.readers.add(ranges);
    this.functions.set(fn, ranges);
    this.written.set(ranges, written);
  }

  private storageOf(access: StorageAccess): Place | undefined {
    const buffer = "buffer" in access ? access.buffer : undefined;
    if ("target" in access && access.target.binding.kind !== "source") return undefined;
    const key = "target" in access ? irGlobalBindingKey(access.target.binding) : `buffer|${access.buffer.id}`;
    let place = this.storage.get(key);
    if (!place) {
      const initial = buffer?.contents ? storedRange(buffer, contentsRange(buffer.contents))! : ZERO;
      place = newPlace(initial, buffer);
      this.storage.set(key, place);
    }
    return place;
  }
}

function newPlace(initial?: Found, buffer?: IrNumberBuffer): Place {
  const join = new RangeJoin();
  join.update(initial, true);
  return { join, initial, buffer, writes: new Map(), readers: new Set() };
}

/** A parameter or a result, unless it is something else than one f64. */
const numberPlace = (types: readonly IrType[]): Place | undefined =>
  types.length === 1 && asVal(types[0]!)?.kind === "f64" ? newPlace() : undefined;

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
