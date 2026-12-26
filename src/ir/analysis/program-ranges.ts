// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which integers the globals and the number buffers of a program can hold.
 *
 * Every write to either is an instruction of some function, so a place holds the union of what is written to it, and
 * what it starts with. A value that is written may rest on the place itself, or on another one: the fixpoint of
 * `IntegerRanges` goes on through the whole program. A function runs again when a place it reads has grown.
 *
 * Only a function that uses such a place takes part (#9459). The ranges of any other one follow from its
 * own body: they are found when its turn comes, and dropped after it.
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
import { asVal } from "../core/types.js";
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
    for (const fn of functions) forEachBodyInstruction(fn, (instr) => this.addPlace(instr));
    for (const fn of functions) this.addSharing(fn);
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
    const shared = this.functions.get(fn);
    if (shared) return shared;
    const own = new IntegerRanges(fn, () => null);
    own.grow();
    // As often as a shared one: the second call goes on where the first ran out of rounds.
    own.narrow();
    own.narrow();
    return own;
  }

  /** What is never read as a number is no place: nothing rests on it. */
  private addPlace(instr: IrInstr): void {
    if (!isNumberRead(instr)) return;
    const key = placeKey(instr);
    if (key === undefined || this.places.has(key)) return;
    const buffer = "buffer" in instr ? instr.buffer : undefined;
    const initial = initialRange(buffer);
    const place: Place = { join: new RangeJoin(), initial, buffer, writes: [], readers: new Set() };
    place.join.update(initial, true);
    this.places.set(key, place);
  }

  private addSharing(fn: IrFunction): void {
    const read = new Set<Place>();
    const writes: { readonly place: Place; readonly value: IrValueId }[] = [];
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "global.get" || instr.kind === "buffer.get") {
        const place = this.placeOf(instr);
        if (place) read.add(place);
      } else if (instr.kind === "global.set" || instr.kind === "buffer.set") {
        const place = this.placeOf(instr);
        if (place) writes.push({ place, value: instr.kind === "global.set" ? instr.value : instr.newValue });
      }
    });
    if (read.size === 0 && writes.length === 0) return;
    const ranges = new IntegerRanges(fn, (access) => this.held(access));
    for (const place of read) place.readers.add(ranges);
    for (const { place, value } of writes) place.writes.push({ ranges, value });
    this.functions.set(fn, ranges);
    this.written.set(ranges, new Set(writes.map(({ place }) => place)));
  }

  private placeOf(access: PlaceRead | PlaceWrite): Place | undefined {
    const key = placeKey(access);
    return key === undefined ? undefined : this.places.get(key);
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

function isNumberRead(instr: IrInstr): instr is PlaceRead {
  if (instr.kind === "buffer.get") return true;
  const type = instr.kind === "global.get" && instr.resultType && asVal(instr.resultType);
  return !!type && (type.kind === "f64" || type.kind === "i32");
}

function placeKey(access: PlaceRead | PlaceWrite): string | undefined {
  if ("buffer" in access) return `buffer|${access.buffer.id}`;
  return access.target.binding.kind === "source" ? irGlobalBindingKey(access.target.binding) : undefined;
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
