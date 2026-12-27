// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10205) The objects that a collection has kept are old, and most collections leave them where they are. Everything
// behind them was made since then. What refers to a new object is a variable, another new object, or an old one that was
// written since: those are in a list. So the work is for what is new, however much the program keeps.
//
// An old object that nobody needs any more stays until a full collection, which comes once the old ones have doubled.
//
// The list has a fixed room between the static objects and the heap. A program that writes into more old objects than fit
// has all old ones read at the next collection, which then comes later, so that this pays.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, LEAVE, loop, op, set, tee, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { OwnGlobals } from "./own-globals.js";
import { HEADER_COUNT, header, load, store } from "./record-layout.js";
import { addressOf } from "./weak-records.js";

/** The bytes of the list, and of an entry. */
export const LIST_SIZE = 1 << 16;
const ENTRY_SIZE = 4;
const WORD = { storage: "i32", offset: 0 } as const;

/**
 * What was written: a record, one element with a value or an address, or a sequence of them as a whole. An entry of the list
 * is an address plus this number. An element may lie at any multiple of four, an object only at one of eight.
 */
export const PLACES = { record: 0, value: 1, address: 2, values: 3, addresses: 7 } as const;
export type Place = keyof typeof PLACES;
export const [ELEMENT_BITS, OBJECT_BITS] = [3, 7] as const;

/** The heap grows by at least so many bytes before it is collected, and by no more before the new objects are. */
const LEAST_GROWTH = 1 << 21;
const MOST_NEW = 1 << 24;

/** The globals, and what each starts with when the heap begins at `heap`. */
const START = {
  /** Where the heap begins. */
  base: (heap: number): number => heap,
  /** Objects in front of this address are old. */
  old: (heap: number): number => heap,
  /** A write into an object in front of this address matters to the list or to a region. Never less than `old`. */
  written: (heap: number): number => heap,
  /** Behind this address the heap is collected. */
  limit: (heap: number): number => heap + LEAST_GROWTH,
  /** Behind this address all old objects are collected before a call of the host. */
  wholeLimit: (heap: number): number => heap + LEAST_GROWTH,
  /** Where the heap ended after the last collection that moved old objects, too, and so many bytes it had kept. */
  full: (heap: number): number => heap,
  kept: (): number => 0,
  /** So many functions have ended since then without enough growth. */
  repeats: (): number => 0,
  /** Where the next entry of the list goes, or zero when there were too many. */
  next: (heap: number): number => heap - LIST_SIZE + ENTRY_SIZE,
  /** The mark of a record that is in the list. It is odd, so that it is never the address in a free record. */
  mark: (): number => 3,
} as const;
type Name = keyof typeof START;

/** `[left, right] -> [the smaller one]`, for operands without effects. */
const smaller = (left: Instr[], right: Instr[]): Instr[] => [
  ...[...left, ...right],
  ...[...left, ...right, op("i32.lt_u"), op("select")],
];
const larger = (left: Instr[], right: Instr[]): Instr[] => [
  ...[...left, ...right],
  ...[...left, ...right, op("i32.gt_u"), op("select")],
];

export class OldObjects {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #allocator: BumpAllocator;
  readonly #own: OwnGlobals<Name>;

  /** The heap begins at `heap`. */
  constructor(sink: ModuleSink, types: DeclaredTypes, allocator: BumpAllocator, heap: number) {
    this.#sink = sink;
    this.#types = types;
    this.#allocator = allocator;
    this.#own = new OwnGlobals(sink, "heap", (name) => START[name](heap));
    allocator.whenReleasing((from) => this.#endAt(from));
  }

  /** The globals that change when the heap begins at `heap` instead, and what they start with then. */
  startingAt(heap: number): (readonly [global: number, value: number])[] {
    return [...this.#own.indices].map(([name, index]) => [index, START[name](heap)]);
  }

  /** `[] -> [address]`: where the heap begins. */
  get base(): Instr {
    return this.#own.read("base");
  }
  /** `[] -> [address]`: where the old objects end. */
  get end(): Instr {
    return this.#own.read("old");
  }
  /** `[] -> [address]`: behind it the heap has to be collected. */
  get limit(): Instr {
    return this.#own.read("limit");
  }

  /** `[] -> [i32]`: whether a write into the object whose address is in the local matters. */
  isWritten(address: number): Instr[] {
    return [get(address), this.#own.read("written"), op("i32.lt_u")];
  }
  /** `[] -> []`: from now on it matters in front of the address `start` pushes, too. */
  watch(start: readonly Instr[]): Instr[] {
    return [...larger([...start], [this.end]), this.#own.write("written")];
  }

  /** `[] -> [address + number]`: what `note` wants to know about the `place` whose address is in the local. */
  entry(address: number, place: Place): Instr[] {
    return PLACES[place] ? [get(address), i32(PLACES[place]), op("i32.or")] : [get(address)];
  }
  /** The place that an element of `type` is, or a sequence of them. */
  elementOf(type: ValType): Place {
    return this.#types.isValue(type) ? "value" : "address";
  }
  sequenceOf(type: ValType): Place {
    return this.#types.isValue(type) ? "values" : "addresses";
  }
  /** `[address, entry] -> []`: the reference to `address` is about to go into the place. */
  note(): Instr {
    const { top } = this.#allocator;
    const [address, entry, number] = [0, 1, 2];
    const next = this.#own.read("next");
    const leaves = (condition: Instr[]): Instr[] => [...condition, when([op("return")])];
    const is = (name: Place): Instr[] => [get(number), i32(PLACES[name]), op("i32.eq")];
    // The element still has the reference from before. When that is to a new object, the element is in the list.
    const element = (name: Place, storage: "i32" | "i64"): Instr[] => [
      ...[get(entry), i32(PLACES[name]), op("i32.sub"), ...load({ storage, offset: 0 })],
    ];
    const hasNew = (value: Instr[]): Instr[] => leaves([...value, this.end, op("i32.ge_u")]);
    const body = (): Instr[] => [
      ...leaves([get(entry), this.end, op("i32.ge_u")]),
      ...leaves([get(address), this.end, op("i32.lt_u")]),
      ...leaves([next, op("i32.eqz")]),
      ...[get(entry), i32(ELEMENT_BITS), op("i32.and"), set(number)],
      ...is("record"),
      when([
        ...leaves([get(entry), ...load(HEADER_COUNT), this.#own.read("mark"), op("i32.eq")]),
        ...header(entry, HEADER_COUNT, [this.#own.read("mark")]),
      ]),
      ...[...is("address"), when(hasNew(element("address", "i32")))],
      ...is("value"),
      when(hasNew([...element("value", "i64"), ...addressOf({ kind: "anyref" }, this.#sink, this.#types)])),
      // Many writes in a row often go into the same sequence. In front of the first entry is a zero.
      ...leaves([next, i32(ENTRY_SIZE), op("i32.sub"), ...load(WORD), get(entry), op("i32.eq")]),
      ...[next, this.base, op("i32.eq")],
      when([
        ...[i32(0), this.#own.write("next")],
        ...[...this.#behind([top], [top, this.base, op("i32.sub")]), this.#own.write("limit"), op("return")],
      ]),
      ...[next, get(entry), ...store(WORD)],
      ...[next, i32(ENTRY_SIZE), op("i32.add"), this.#own.write("next")],
    ];
    return call(this.#sink.helper("__note_old", [I32, I32], [], [I32], body));
  }

  /** `[] -> [i32]`: whether the list has all that was written. */
  get isListed(): Instr {
    return this.#own.read("next");
  }
  /** `[] -> [address]`: where the static objects end, and the room for the list begins. */
  get staticEnd(): Instr[] {
    return [this.base, i32(LIST_SIZE), op("i32.sub")];
  }
  /** `[] -> [address]`: the first entry, behind a word that is zero. */
  get #first(): Instr[] {
    return [this.base, i32(LIST_SIZE - ENTRY_SIZE), op("i32.sub")];
  }
  /** `[] -> []`: runs `visit` with each entry in the local `entry`. */
  eachWritten(at: number, entry: number, visit: readonly Instr[]): Instr[] {
    return [
      ...[...this.#first, set(at)],
      loop([
        ...[get(at), this.#own.read("next"), op("i32.eq"), LEAVE],
        ...[get(at), ...load(WORD), set(entry), ...visit],
        ...[get(at), i32(ENTRY_SIZE), op("i32.add"), set(at)],
      ]),
    ];
  }

  /**
   * `[] -> [address or 0]`: what to collect, if anything, of the memory allocated since the heap ended at `start`: the
   * objects behind the address. `isLeft` pushes whether a function ends that has built nothing for its caller. Then much
   * of the memory is probably garbage, so old objects go sooner.
   */
  due(start: readonly Instr[], isLeft: readonly Instr[]): Instr[] {
    const { top } = this.#allocator;
    const from = 2;
    const isHalf = (of: Instr[]): Instr[] => [
      top,
      get(from),
      op("i32.sub"),
      ...of,
      i32(1),
      op("i32.shr_u"),
      op("i32.ge_u"),
    ];
    const body = (): Instr[] => [
      ...[get(0), this.end, op("i32.lt_u")],
      when([...[get(0), get(1), this.#mayGo()], when([get(0), op("return")])]),
      ...[...larger([get(0)], [this.end]), set(from)],
      // Where most of what is new is older, a function around this one can free more, unless there is little room left.
      ...[get(from), i32(0)],
      ...[...isHalf([top, this.end, op("i32.sub")]), ...isHalf([i32(0), top, op("i32.sub")]), op("i32.or")],
      ...[top, this.limit, op("i32.gt_u"), op("i32.and"), op("select")],
    ];
    return [...start, ...isLeft, call(this.#sink.helper("__collect_due", [I32, I32], [I32], [I32], body))];
  }
  /**
   * `[start, isLeft] -> [i32]`: whether old objects behind `start` go, too. The work is to read all others, and to move
   * what the last such collection has kept, unless that lies in front. The growth since then has to be as much, or a
   * quarter of it at the end of a function. Most of the growth has to be behind `start`: otherwise a function around this
   * one can free more. Before a call of the host the heap has to have doubled instead: what functions kept while they ran
   * says little about what is in use then.
   *
   * What the last collection kept was often for a function that this one called, and nobody needs it any more. So half of
   * it counts as growth at an end. But something else may keep it, and each function around this one would move it again.
   * So it counts only for the first, second, fourth, eighth and so on of them.
   */
  #mayGo(): Instr {
    const { top } = this.#allocator;
    const [start, isLeft, own, growth, work] = [0, 1, 2, 3, 4];
    const [kept, repeats] = [this.#own.read("kept"), this.#own.read("repeats")];
    const isEnough = [get(growth), ...this.#behind([top], [get(work)]), top, op("i32.sub"), op("i32.ge_u")];
    const isOwn = [get(own), get(growth), i32(1), op("i32.shr_u"), op("i32.ge_u")];
    const body = (): Instr[] => [
      ...[get(start), this.base, op("i32.eq")],
      when([top, this.#own.read("wholeLimit"), op("i32.ge_u"), op("return")]),
      ...[top, get(start), op("i32.sub"), set(own), top, this.#own.read("full"), op("i32.sub"), set(growth)],
      ...[...isOwn, op("i32.eqz"), when([i32(0), op("return")])],
      ...[get(start), this.base, op("i32.sub"), ...smaller([kept], [get(own)]), op("i32.add")],
      ...[i32(0), i32(2), get(isLeft), op("i32.eqz"), op("select"), op("i32.shr_u"), set(work)],
      ...[...isEnough, when([i32(0), this.#own.write("repeats"), i32(1), op("return")])],
      ...[get(isLeft), op("i32.eqz"), when([i32(0), op("return")])],
      ...[repeats, i32(1), op("i32.add"), this.#own.write("repeats")],
      ...[repeats, repeats, i32(1), op("i32.sub"), op("i32.and"), when([i32(0), op("return")])],
      ...[get(growth), kept, i32(1), op("i32.shr_u"), op("i32.add"), set(growth), ...isEnough],
    ];
    return call(this.#sink.helper("__old_may_go", [I32, I32], [I32], [I32, I32, I32], body));
  }
  /** `[] -> []`: all that is left is old, after the objects behind the address `from` pushes were collected. */
  settle(from: Instr): Instr[] {
    const { top } = this.#allocator;
    const body = (): Instr[] => [
      ...[get(0), this.end, op("i32.lt_u")],
      when([top, this.#own.write("full"), top, get(0), op("i32.sub"), this.#own.write("kept")]),
      ...[get(0), this.base, op("i32.eq")],
      when([...this.#behind([top], [top, this.base, op("i32.sub")]), this.#own.write("wholeLimit")]),
      ...[top, this.#own.write("old"), top, this.#own.write("written"), ...this.#limitBehind(top)],
      ...[...this.#first, this.#own.write("next")],
      ...[this.#own.read("mark"), i32(2), op("i32.add"), this.#own.write("mark")],
    ];
    return [from, call(this.#sink.helper("__heap_settle", [I32], [], [], body))];
  }
  /** `[] -> []`: there was no room for a collection, so the next one comes after a third of what is left. */
  postpone(): Instr[] {
    return [...this.#behind([this.#allocator.top], [i32(-1)]), this.#own.write("limit")];
  }
  /** `[] -> []`: the new objects are collected when they take as much as the heap that ends at `end`, but not too much. */
  #limitBehind(end: Instr): Instr[] {
    const growth = smaller([end, this.base, op("i32.sub")], [i32(MOST_NEW)]);
    return [...this.#behind([end], growth), this.#own.write("limit")];
  }

  /** `[] -> [address]`: so many bytes behind `end`, but as much room as that, and more, is left. */
  #behind(end: Instr[], growth: Instr[]): Instr[] {
    const [address, bytes, room] = [0, 1, 2];
    const body = (): Instr[] => [
      ...[...larger([get(bytes)], [i32(LEAST_GROWTH)]), set(bytes)],
      ...[i32(0), get(address), op("i32.sub"), i32(3), op("i32.div_u"), set(room)],
      ...[...smaller([get(bytes)], [get(room)]), get(address), op("i32.add")],
    ];
    return [...end, ...growth, call(this.#sink.helper("__heap_behind", [I32, I32], [I32], [I32], body))];
  }

  /** `[] -> []`: the memory from the address `from` pushes on goes. */
  #endAt(from: readonly Instr[]): Instr[] {
    return [this.end, ...from, op("i32.gt_u"), when([...from, this.#shrink()])];
  }
  /** `[address] -> []`: with it go old objects. */
  #shrink(): Instr {
    const [end, at, kept, entry] = [0, 1, 2, 3];
    const next = this.#own.read("next");
    const size = [get(end), this.base, op("i32.sub")];
    const lower = (name: "full" | "kept" | "wholeLimit", to: Instr[]): Instr[] => [
      ...smaller([this.#own.read(name)], to),
      this.#own.write(name),
    ];
    const body = (): Instr[] => [
      ...[get(end), this.#own.write("old"), ...this.#limitBehind(get(end))],
      ...[...lower("full", [get(end)]), ...lower("kept", size)],
      ...[...this.#behind([get(end)], size), set(at), ...lower("wholeLimit", [get(at)])],
      next,
      when([
        ...[...this.#first, tee(at), set(kept)],
        loop([
          ...[get(at), next, op("i32.eq"), LEAVE],
          ...[get(at), ...load(WORD), tee(entry), get(end), op("i32.lt_u")],
          when([get(kept), get(entry), ...store(WORD), get(kept), i32(ENTRY_SIZE), op("i32.add"), set(kept)]),
          ...[get(at), i32(ENTRY_SIZE), op("i32.add"), set(at)],
        ]),
        ...[get(kept), this.#own.write("next")],
      ]),
    ];
    return call(this.#sink.helper("__heap_shrink", [I32], [], [I32, I32, I32], body));
  }
}
