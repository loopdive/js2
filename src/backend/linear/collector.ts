// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441, ADR-0017) The collector for what a program keeps from one call of the host to the next. A region gives back all
// that a call allocated or nothing, so a call that keeps one object keeps the rest of its memory too. The collector runs
// before a call begins. No function of the module is active then: only globals and static objects lead to others, and no
// code pays for finding variables.
//
// It copies what can be reached behind the top of the heap, in the order in which it finds it, and moves the copies down
// to where the heap begins. Every reference is written once, with the address the object has in the end.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { GlobalDef } from "../../wasm/model/module-records.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, I64, i32, i64, loop, op, set, tee, when } from "./emit.js";
import type { LoweredGlobal } from "./function-lowering.js";
import type { ModuleSink } from "./module-sink.js";
import { HEADER_COUNT, HEADER_TYPE, type Layouts, load, store } from "./record-layout.js";
import type { StaticImage } from "./static-image.js";
import { TypeSwitch } from "./type-switch.js";
import { isAddress, unboxAddress } from "./value-code.js";
import type { WeakRecords } from "./weak-records.js";

type ModuleVariable = Pick<LoweredGlobal, "type" | "index">;

/** The heap doubles before the collector looks at it again, and it grows by this many bytes at least. */
const LEAST_GROWTH = 1 << 23;
/**
 * The next collection comes before this address where it can. From 2 GB on the 4 GB have no room for the copies, and
 * the calls until then need some, too.
 */
const LAST_LIMIT = 0x78000000;
/**
 * So many calls inside each other have to fit on the stack before anything moves. The collector's own go six deep, with
 * larger frames: the optimized code of V8 needs the room of 80 to 96 such calls. A program that runs out of stack may be
 * called again (#9616), and no object may be on its way then.
 */
const CALLS_THAT_FIT = 256;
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

const addressGlobal = (name: string, mutable: boolean, start: number): GlobalDef => ({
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
  readonly #static: Pick<StaticImage, "start" | "end">;
  readonly #caches: WeakRecords;
  /** The globals of a program with a call that can collect: where the heap begins, and up to where it may grow. */
  #heap: { readonly base: number; readonly limit: number } | undefined;

  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    layouts: Layouts,
    allocator: BumpAllocator,
    globals: readonly ModuleVariable[],
    image: Pick<StaticImage, "start" | "end">,
    caches: WeakRecords,
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#allocator = allocator;
    this.#roots = globals.filter(({ type }) => types.isReference(type));
    this.#blocks = new TypeSwitch(types);
    this.#static = image;
    this.#caches = caches;
  }

  /** The globals that change when the static data ends at `staticEnd` instead, and what they start with then. */
  startingAt(staticEnd: number): (readonly [global: number, value: number])[] {
    if (!this.#heap) return [];
    return [
      [this.#heap.base, staticEnd],
      [this.#heap.limit, firstLimit(staticEnd)],
    ];
  }

  /** `[] -> []`, where a call of the host begins. It collects nothing while one of the globals `busy` is not zero. */
  beforeCall(busy: readonly number[]): Instr[] {
    this.#heap ??= {
      base: this.#sink.addGlobal(addressGlobal("__heap_base", false, this.#static.end)),
      limit: this.#sink.addGlobal(addressGlobal("__heap_limit", true, firstLimit(this.#static.end))),
    };
    const { base, limit } = this.#heap;
    const collect = this.#collect({ op: "global.get", index: base }, limit);
    const whenIdle = busy.reduce<Instr[]>(
      (then, index) => [{ op: "global.get", index }, op("i32.eqz"), when(then)],
      [call(collect)],
    );
    return [this.#allocator.top, { op: "global.get", index: limit }, op("i32.gt_u"), when(whenIdle)];
  }

  #collect(base: Instr, limit: number): number {
    const { top } = this.#allocator;
    const [copies, shift, block] = [0, 1, 2];
    const follow = (from: Instr, to: Instr): Instr[] => [
      from,
      set(block),
      loop([
        ...[get(block), to, op("i32.ge_u"), { op: "br_if", depth: 1 } as Instr],
        ...[get(block), get(shift), call(this.#follow()), set(block)],
      ]),
    ];
    return this.#sink.helper("__collect", [], [], [I32, I32, I32], () => [
      ...this.#testStack(),
      // The copies take no more than the heap does now. Without room for that everything stays where it is.
      ...this.#allocator.reserve([top, base, op("i32.sub")]),
      when([
        ...[top, tee(copies), base, op("i32.sub"), set(shift)],
        ...this.#roots.flatMap(({ type, index }): Instr[] => [
          { op: "global.get", index },
          ...this.#moved(type, shift),
          { op: "global.set", index },
        ]),
        ...follow(i32(this.#static.start), base),
        ...follow(get(copies), top),
        ...[base, get(copies), top, get(copies), op("i32.sub"), op("memory.copy")],
        ...this.#allocator.release([top, get(shift), op("i32.sub")]),
      ]),
      ...this.#nextLimit(),
      { op: "global.set", index: limit },
    ]);
  }
  /** `[] -> []`: stops the program where the stack has no room for the collector. */
  #testStack(): Instr[] {
    const calls = 0;
    const again = { op: "call", funcIdx: 0 } satisfies Instr;
    // The function calls itself, and its number is known once it is there.
    again.funcIdx = this.#sink.helper("__test_stack", [I32], [], [], () => [
      get(calls),
      when([get(calls), i32(1), op("i32.sub"), again]),
    ]);
    return [i32(CALLS_THAT_FIT), call(again.funcIdx)];
  }
  /** `[] -> [address]`: the last one where there is no other. */
  #nextLimit(): Instr[] {
    const { top } = this.#allocator;
    const [end, growth] = [0, 1];
    const either = (other: readonly Instr[], comparison: "i32.lt_s" | "i32.gt_s"): Instr[] => [
      ...[get(growth), ...other, get(growth), ...other, op(comparison), op("select")],
    ];
    const body = (): Instr[] => [
      ...[get(end), i32(0), op("i32.lt_s"), when([i32(-1), op("return")])],
      ...[i32(LAST_LIMIT), get(end), op("i32.sub"), set(growth)],
      ...[...either([get(end)], "i32.lt_s"), set(growth)],
      ...[get(end), ...either([i32(LEAST_GROWTH)], "i32.gt_s"), op("i32.add")],
    ];
    return [top, call(this.#sink.helper("__next_limit", [I32], [I32], [I32], body))];
  }

  /** `[reference] -> [reference]`: where the object is in the end. It is copied when it has not been. */
  #moved(type: ValType, shift: number): Instr[] {
    return [get(shift), call(this.#types.isValue(type) ? this.#moveValue() : this.#move())];
  }
  /** `[address, shift] -> [address]`: a copy lies `shift` bytes behind its place. Null and static objects stay. */
  #move(): number {
    const base: Instr = { op: "global.get", index: this.#heap!.base };
    const [address, shift, bytes, copy] = [0, 1, 2, 3];
    return this.#sink.helper("__move", [I32, I32], [I32], [I32, I32], () => [
      ...[get(address), base, op("i32.lt_u"), when([get(address), op("return")])],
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
      ...[get(address), get(copy), i32(BLOCK_HEADER.size), op("i32.add"), get(shift), op("i32.sub"), tee(copy)],
      ...store({ storage: "i32", offset: BLOCK_HEADER.refCount }),
      get(copy),
    ]);
  }
  /** `[jsvalue, shift] -> [jsvalue]`. */
  #moveValue(): number {
    const [value, shift] = [0, 1];
    return this.#sink.helper("__move_value", [I64, I32], [I64], [], () => [
      ...isAddress(this.#types.encoding, value),
      when(
        [
          ...[get(value), i64(-1n << 32n), op("i64.and")],
          ...[get(value), ...unboxAddress(), get(shift), call(this.#move()), op("i64.extend_i32_u"), op("i64.or")],
        ],
        [get(value)],
        I64,
      ),
    ]);
  }

  /** `[block, shift] -> [next block]`: what the block refers to moves. */
  #follow(): number {
    const [address, shift] = [0, 1];
    return this.#sink.helper("__follow", [I32, I32], [I32], [], () => [
      ...[get(address), i32(BLOCK_HEADER.size), op("i32.add"), set(address)],
      ...this.#blocks.on([get(address), ...load(HEADER_TYPE)], (type) => this.#references(type, address, shift)),
      ...[get(address), get(address), call(this.#size()), op("i32.add")],
      ...blockEnd(),
    ]);
  }
  /** `[] -> []`: the references of the block of `type` in `address` move. A cache loses them. */
  #references(type: number, address: number, shift: number): Instr[] {
    if (this.#types.definition(type).kind === "array") return this.#elements(type, address, shift);
    if (this.#types.role(type) === "cache") return this.#caches.empty(type, address);
    return this.#layouts
      .references(type)
      .flatMap(({ type: field, at }) => [
        ...[get(address), get(address), ...load(at)],
        ...[...this.#moved(field, shift), ...store(at)],
      ]);
  }
  #elements(type: number, address: number, shift: number): Instr[] {
    const { element } = this.#types.sequence(type);
    if (!this.#types.isReference(element)) return [];
    const { elements, elementSize, length } = this.#layouts.sequence(type);
    const [at, , end] = [0, 1, 2];
    const each = this.#sink.helper(`__follow_${elements.storage}`, [I32, I32], [], [I32], () => [
      ...[get(at), get(at), ...load(length), i32(elementSize), op("i32.mul"), op("i32.add"), set(end)],
      loop([
        ...[get(at), get(end), op("i32.eq"), { op: "br_if", depth: 1 } as Instr],
        ...[get(at), get(at), ...load(elements), ...this.#moved(element, shift), ...store(elements)],
        ...[get(at), i32(elementSize), op("i32.add"), set(at)],
      ]),
    ]);
    return [get(address), get(shift), call(each)];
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
      return [...this.#blocks.on([get(address), ...load(HEADER_TYPE)], sizeOf), get(size)];
    });
  }
}
