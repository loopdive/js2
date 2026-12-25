// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441, #9466, ADR-0017) The collector for what a program keeps. A region gives back all that a call or the passes of a
// loop allocated, or nothing, so one object that stays keeps the rest of the memory too. The collector runs at two places
// where it can find every reference without help from the code that made it:
// - before a call of the host begins. No function of the module is active then, and it can move the whole heap;
// - before a pass of a loop. It moves only what lies behind the place where the heap ended when the loop began to run. The
//   functions that called this one, and the operands below the loop, got their values before, so they refer to nothing
//   there. That leaves the variables of the function itself, globals and older objects.
//
// It copies what can be reached behind the top of the heap, in the order in which it finds it, and moves the copies down
// to where the first object that may move was. Every reference is written once, with the address the object has in the end.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { GlobalDef } from "../../wasm/model/module-records.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, I64, i32, i64, loop, op, set, tee, when } from "./emit.js";
import type { LoweredGlobal } from "./function-lowering.js";
import type { ModuleSink } from "./module-sink.js";
import { HEADER_COUNT, HEADER_TYPE, type Layouts, load, store } from "./record-layout.js";
import { FIRST_ADDRESS, REGION_SIZE } from "./static-image.js";
import { TypeSwitch } from "./type-switch.js";
import { isAddress, unboxAddress } from "./value-code.js";

type ModuleVariable = Pick<LoweredGlobal, "type" | "index">;

/** The heap doubles before the collector looks at it again, and it grows by this many bytes at least. */
const LEAST_GROWTH = 1 << 23;
/** In place of a type's number: the block has moved, and the other word of its header is the new address. */
const MOVED = 0;

const firstLimit = (staticEnd: number): number => staticEnd + Math.max(LEAST_GROWTH, staticEnd);

/** `[address behind the last byte] -> [address of the next block]`. */
const blockEnd = (): Instr[] => [i32(7), op("i32.add"), i32(-8), op("i32.and")];
/** Up to so many bytes a loop over words is faster than the instruction for any number of them. */
const FEW_BYTES = 128;
/** `[] -> []`: copies `bytes`, a multiple of eight that is not zero, and may change the variable. */
function copyBlock(to: number, from: number, bytes: number): Instr[] {
  const word = { storage: "i64", offset: 0 } as const;
  const at = (block: number): Instr[] => [get(block), get(bytes), op("i32.add")];
  const words = loop([
    ...[get(bytes), op("i32.eqz"), { op: "br_if", depth: 1 } as Instr],
    ...[get(bytes), i32(8), op("i32.sub"), set(bytes)],
    ...[...at(to), ...at(from), ...load(word), ...store(word)],
  ]);
  const all = [get(to), get(from), get(bytes), op("memory.copy")];
  return [get(bytes), i32(FEW_BYTES), op("i32.gt_u"), when(all, [words])];
}

type GlobalGet = Extract<Instr, { op: "global.get" }>;
const write = ({ index }: GlobalGet): Instr => ({ op: "global.set", index });
interface HeapGlobals {
  /** Where the static objects end. */
  readonly base: GlobalGet;
  /** Up to where the heap may grow. */
  readonly limit: GlobalGet;
  /** Objects from here on move, */
  readonly from: GlobalGet;
  /** and their copies lie so many bytes behind their place for a while. */
  readonly shift: GlobalGet;
}
/** A variable of the function that collects. */
export interface LocalVariable {
  readonly type: ValType;
  readonly local: number;
}

const address = (name: string, mutable: boolean, start: number): GlobalDef => ({
  name,
  type: I32,
  mutable,
  init: [i32(start)],
});

export class Collector {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #allocator: BumpAllocator;
  readonly #roots: readonly ModuleVariable[];
  readonly #blocks: TypeSwitch;
  readonly #staticEnd: number;
  /** The globals of a program that can collect; undefined in one that cannot. */
  #globals: HeapGlobals | undefined;

  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    layouts: Layouts,
    allocator: BumpAllocator,
    globals: readonly ModuleVariable[],
    staticEnd: number,
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#allocator = allocator;
    this.#roots = globals.filter(({ type }) => types.isReference(type));
    this.#blocks = new TypeSwitch(types);
    this.#staticEnd = staticEnd;
  }

  get #heap(): HeapGlobals {
    const add = (name: string, mutable: boolean, start: number): GlobalGet => ({
      op: "global.get",
      index: this.#sink.addGlobal(address(`__heap_${name}`, mutable, start)),
    });
    return (this.#globals ??= {
      base: add("base", false, this.#staticEnd),
      limit: add("limit", true, firstLimit(this.#staticEnd)),
      from: add("from", true, 0),
      shift: add("shift", true, 0),
    });
  }

  /** The globals that change when the static data ends at `staticEnd` instead, and what they start with then. */
  startingAt(staticEnd: number): (readonly [global: number, value: number])[] {
    if (!this.#globals) return [];
    const { base, limit } = this.#globals;
    return [
      [base.index, staticEnd],
      [limit.index, firstLimit(staticEnd)],
    ];
  }

  /** `[] -> [address]`: behind it the heap has grown enough to be collected. */
  get limit(): Instr {
    return this.#heap.limit;
  }

  /** `[] -> []`, between two calls of the host. */
  beforeCall(): Instr[] {
    const { base, limit } = this.#heap;
    return [this.#allocator.top, limit, op("i32.gt_u"), when(this.#collect([base], []))];
  }

  /**
   * `[] -> [i32]`: whether the pass of a loop that began to run when the heap ended at `start` should collect. A loop
   * that has allocated less than half of the heap leaves it to one around it, which can free more.
   */
  isDue(start: number): Instr[] {
    const { top } = this.#allocator;
    const { base, limit } = this.#heap;
    const body = (): Instr[] => [
      ...[top, limit, op("i32.gt_u")],
      ...[top, get(0), op("i32.sub"), get(0), base, op("i32.sub"), op("i32.ge_u"), op("i32.and")],
    ];
    return [get(start), call(this.#sink.helper("__collect_is_due", [I32], [I32], [], body))];
  }
  /**
   * `[] -> []`: collects what a loop has allocated since the heap ended at `start`. `live` are the variables that are read
   * again. Those of the functions that called this one were filled before, so they refer to nothing that moves.
   */
  inLoop(start: number, live: readonly LocalVariable[]): Instr[] {
    return this.#collect([get(start)], live);
  }

  #collect(from: Instr[], live: readonly LocalVariable[]): Instr[] {
    const locals = live.flatMap(({ type, local }) => [get(local), ...this.#moved(type), set(local)]);
    return [...from, call(this.#begin()), when([...locals, call(this.#end())])];
  }
  /** `[from] -> [i32]`: the globals move. Answers zero without room for the copies; then everything stays where it is. */
  #begin(): number {
    const { top } = this.#allocator;
    const heap = this.#heap;
    return this.#sink.helper("__collect", [I32], [I32], [], () => [
      ...[get(0), write(heap.from), top, get(0), op("i32.sub"), write(heap.shift)],
      // The copies take no more than what they are copied from.
      ...this.#allocator.reserve([heap.shift]),
      ...[op("i32.eqz"), when([...this.#nextLimit(), write(heap.limit), i32(0), op("return")])],
      ...this.#roots.flatMap(({ type, index }): Instr[] => [
        { op: "global.get", index },
        ...this.#moved(type),
        { op: "global.set", index },
      ]),
      i32(1),
    ]);
  }
  /** `[] -> []`: what the older objects and the copies refer to moves, and the copies move to their place. */
  #end(): number {
    const { top } = this.#allocator;
    const { from, shift, limit } = this.#heap;
    const [copies, block] = [0, 1];
    const follow = (first: Instr, end: Instr): Instr[] => [
      ...[first, set(block)],
      loop([
        ...[get(block), end, op("i32.ge_u"), { op: "br_if", depth: 1 } as Instr],
        ...[get(block), call(this.#follow()), set(block)],
      ]),
    ];
    return this.#sink.helper("__collect_rest", [], [], [I32, I32], () => [
      ...[from, shift, op("i32.add"), set(copies)],
      ...follow(i32(FIRST_ADDRESS), from),
      ...follow(get(copies), top),
      ...[from, get(copies), top, get(copies), op("i32.sub"), op("memory.copy")],
      ...this.#allocator.release([top, shift, op("i32.sub")]),
      ...[...this.#nextLimit(), write(limit)],
    ]);
  }
  /** `[] -> [address]`: the last one where there is no other. */
  #nextLimit(): Instr[] {
    const { top } = this.#allocator;
    const growth = [top, i32(LEAST_GROWTH), top, i32(LEAST_GROWTH), op("i32.gt_u"), op("select")];
    return [...[top, ...growth, op("i32.add"), i32(-1)], ...[top, i32(0), op("i32.ge_s"), op("select")]];
  }

  /** `[reference] -> [reference]`: where the object is in the end. It is copied when it has not been. */
  #moved(type: ValType): Instr[] {
    return [call(this.#types.isValue(type) ? this.#moveValue() : this.#move())];
  }
  /** `[address] -> [address]`: a copy lies `shift` bytes behind its place. Null and older objects stay. */
  #move(): number {
    const { from, shift } = this.#heap;
    const [address, bytes, copy] = [0, 1, 2];
    return this.#sink.helper("__move", [I32], [I32], [I32, I32], () => [
      ...[get(address), from, op("i32.lt_u"), when([get(address), op("return")])],
      ...[get(address), ...load(HEADER_TYPE), i32(MOVED), op("i32.eq")],
      when([get(address), ...load(HEADER_COUNT), op("return")]),
      ...[get(address), get(address), call(this.#size()), op("i32.add"), ...blockEnd(), get(address), op("i32.sub")],
      ...[i32(BLOCK_HEADER.size), op("i32.add"), set(bytes)],
      ...[get(address), i32(BLOCK_HEADER.size), op("i32.sub"), set(address)],
      ...this.#allocator.claim(get(bytes)),
      set(copy),
      ...copyBlock(copy, address, bytes),
      // The header of the old block names the new one.
      ...[get(address), i32(MOVED), ...store({ storage: "i32", offset: BLOCK_HEADER.blockIndex })],
      ...[get(address), get(copy), i32(BLOCK_HEADER.size), op("i32.add"), shift, op("i32.sub"), tee(copy)],
      ...store({ storage: "i32", offset: BLOCK_HEADER.refCount }),
      get(copy),
    ]);
  }
  /** `[jsvalue] -> [jsvalue]`. */
  #moveValue(): number {
    const value = 0;
    return this.#sink.helper("__move_value", [I64], [I64], [], () => [
      ...isAddress(this.#types.encoding, value),
      when(
        [
          ...[get(value), i64(-1n << 32n), op("i64.and")],
          ...[get(value), ...unboxAddress(), call(this.#move()), op("i64.extend_i32_u"), op("i64.or")],
        ],
        [get(value)],
        I64,
      ),
    ]);
  }

  /** `[block] -> [next block]`: what the block refers to moves. */
  #follow(): number {
    const address = 0;
    return this.#sink.helper("__follow", [I32], [I32], [], () => [
      ...[get(address), i32(BLOCK_HEADER.size), op("i32.add"), set(address)],
      ...this.#blocks.on([get(address), ...load(HEADER_TYPE)], (type) => this.#references(type, address)),
      ...[get(address), get(address), call(this.#size()), op("i32.add")],
      ...blockEnd(),
    ]);
  }
  /** `[] -> []`: the references of the block of `type` in `address` move. */
  #references(type: number, address: number): Instr[] {
    if (this.#types.definition(type).kind === "array") return this.#elements(type, address);
    return this.#layouts
      .record(type)
      .references.flatMap(({ type: field, place }) => [
        ...[get(address), get(address), ...load(place)],
        ...[...this.#moved(field), ...store(place)],
      ]);
  }
  #elements(type: number, address: number): Instr[] {
    const { element } = this.#types.sequence(type);
    if (!this.#types.isReference(element)) return [];
    const { elements, elementSize, length } = this.#layouts.sequence(type);
    const [at, end] = [0, 1];
    const each = this.#sink.helper(`__follow_${elements.storage}`, [I32], [], [I32], () => [
      ...[get(at), get(at), ...load(length), i32(elementSize), op("i32.mul"), op("i32.add"), set(end)],
      loop([
        ...[get(at), get(end), op("i32.eq"), { op: "br_if", depth: 1 } as Instr],
        ...[get(at), get(at), ...load(elements), ...this.#moved(element), ...store(elements)],
        ...[get(at), i32(elementSize), op("i32.add"), set(at)],
      ]),
    ]);
    return [get(address), call(each)];
  }

  /** `[address] -> [bytes behind the header]`. */
  #size(): number {
    const address = 0;
    return this.#sink.helper("__size_of", [I32], [I32], [I32], () => {
      const size = 1;
      const sizeOf = (type: number): Instr[] => {
        if (this.#types.definition(type).kind !== "array") return [i32(this.#layouts.record(type).size), set(size)];
        const { elements, elementSize, length } = this.#layouts.sequence(type);
        const bytes = [get(address), ...load(length), i32(elementSize), op("i32.mul")];
        return [...bytes, i32(elements.offset), op("i32.add"), set(size)];
      };
      return [
        // The block of a region has no type.
        ...[i32(REGION_SIZE), set(size)],
        ...this.#blocks.on([get(address), ...load(HEADER_TYPE)], sizeOf),
        get(size),
      ];
    });
  }
}
