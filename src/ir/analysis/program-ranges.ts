// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which integers the globals and the number buffers of a program can hold.
 *
 * Every write to either is an instruction of some function, so a place holds the union of what is written to it, and
 * what it starts with. A value that is written may rest on the place itself, or on another one: the fixpoint of
 * `IntegerRanges` goes on through the whole program. A function runs again when a place it reads has grown.
 */
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import {
  type IrFunction,
  type IrInstr,
  type IrInstrBufferGet,
  type IrInstrBufferSet,
  type IrInstrGlobalGet,
  type IrInstrGlobalSet,
  type IrValueId,
} from "../core/nodes.js";
import { BUFFER_LAYOUTS, type IrNumberBuffer } from "../core/number-buffers.js";
import type { IntegerRange } from "./integer-range.js";
import { INT32 } from "./operator-ranges.js";
import { RangeJoin, unionOfFound, type Found } from "./range-join.js";
import { IntegerRanges } from "./value-ranges.js";

type PlaceRead = IrInstrGlobalGet | IrInstrBufferGet;
type PlaceWrite = IrInstrGlobalSet | IrInstrBufferSet;

interface Place {
  readonly join: RangeJoin;
  readonly initial: Found;
  /** Absent for a global. */
  readonly buffer?: IrNumberBuffer;
  readonly writes: { readonly ranges: IntegerRanges; readonly value: IrValueId }[];
  readonly readers: Set<IntegerRanges>;
}

export class ProgramRanges {
  private readonly places = new Map<string, Place>();
  private readonly functions = new Map<IrFunction, IntegerRanges>();
  private readonly written = new Map<IntegerRanges, Set<Place>>();

  constructor(functions: readonly IrFunction[]) {
    for (const fn of functions) this.addFunction(fn);
    const waiting = new Set(this.functions.values());
    for (const ranges of waiting) {
      waiting.delete(ranges);
      ranges.grow();
      for (const place of this.written.get(ranges)!)
        if (place.join.update(this.flowingTo(place), true)) for (const reader of place.readers) waiting.add(reader);
    }
    // First the counters and what is computed from them, then the places that hold it, then their readers.
    for (const ranges of this.functions.values()) ranges.narrow();
    for (const place of this.places.values()) place.join.update(this.flowingTo(place), false);
    for (const ranges of this.functions.values()) ranges.narrow();
  }

  /** The ranges of a function of the program. */
  rangesOf(fn: IrFunction): IntegerRanges {
    return this.functions.get(fn)!;
  }

  private addFunction(fn: IrFunction): void {
    const ranges = new IntegerRanges(fn, (read) => this.held(read));
    const written = new Set<Place>();
    const visit = (instr: IrInstr): void => {
      if (instr.kind === "global.get" || instr.kind === "buffer.get") this.placeOf(instr)?.readers.add(ranges);
      if (instr.kind !== "global.set" && instr.kind !== "buffer.set") return;
      const place = this.placeOf(instr);
      if (!place) return;
      place.writes.push({ ranges, value: instr.kind === "global.set" ? instr.value : instr.newValue });
      written.add(place);
    };
    forEachBodyInstruction(fn, visit);
    this.functions.set(fn, ranges);
    this.written.set(ranges, written);
  }

  private placeOf(access: PlaceRead | PlaceWrite): Place | undefined {
    const buffer = "buffer" in access ? access.buffer : undefined;
    if ("target" in access && access.target.binding.kind !== "source") return undefined;
    const key = "target" in access ? irGlobalBindingKey(access.target.binding) : `buffer|${access.buffer.id}`;
    let place = this.places.get(key);
    if (!place) {
      const initial = initialRange(buffer);
      place = { join: new RangeJoin(), initial, buffer, writes: [], readers: new Set() };
      place.join.update(initial, true);
      this.places.set(key, place);
    }
    return place;
  }

  private held(read: PlaceRead): Found | undefined {
    const place = this.placeOf(read);
    return place ? place.join.found : null;
  }

  private flowingTo({ initial, writes, buffer }: Place): Found | undefined {
    const written = writes.map(({ ranges, value }) => {
      const found = ranges.found(value);
      return buffer ? storedRange(buffer, found) : found;
    });
    return unionOfFound([initial, ...written]);
  }
}

/** Rewrites each function of a program by its ranges. One that has yet to be split into its states stays as it is. */
export function mapWithRanges(
  functions: readonly IrFunction[],
  rewrite: (fn: IrFunction, ranges: IntegerRanges) => IrFunction,
): readonly IrFunction[] {
  const program = new ProgramRanges(functions);
  return functions.map((fn) => (fn.asyncPlan ? fn : rewrite(fn, program.rangesOf(fn))));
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
  return value && value.min >= whole.min && value.max <= whole.max ? value : whole;
}
