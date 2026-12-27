// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441, #9466, ADR-0017) The collector for what a program keeps. A region gives back all that a call or the passes of a
// loop allocated, or nothing, so one object that stays keeps the rest of the memory too. The collector runs at three places
// where it can find every reference without help from the code that made it:
// - before a call of the host begins. No function of the module is active then, and it can move the whole heap;
// - before a pass of a loop. It moves only what lies behind the place where the heap ended when the loop began to run. The
//   functions that called this one, and the operands below the loop, got their values before, so they refer to nothing
//   there. That leaves the variables of the function itself, globals and older objects;
// - where a function with a loop (#10157) or a recursive one (#10017) ends, the same way. Of its variables only the
//   results are left.
//
// It copies what can be reached behind the top of the heap, in the order in which it finds it, and moves the copies down
// to where the first object that may move was. Every reference is written once, with the address the object has in the end.
// A large heap, and one without room for the copies, is compacted in place instead (`compactor.ts`).

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import { Compactor } from "./compactor.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, I64, i64, LEAVE, loop, op, readGlobal, set, tee, when, writeGlobal } from "./emit.js";
import type { LoweredGlobal } from "./function-lowering.js";
import type { ModuleSink } from "./module-sink.js";
import type { OldObjects } from "./old-objects.js";
import { OwnGlobals } from "./own-globals.js";
import { HEADER_COUNT, HEADER_TYPE, type Layouts, load, store } from "./record-layout.js";
import { REGION_SIZE } from "./static-image.js";
import { TypeSwitch } from "./type-switch.js";
import { isAddress, unboxAddress } from "./value-code.js";
import type { WeakRecords } from "./weak-records.js";
import { WrittenPlaces } from "./written-places.js";

type ModuleVariable = Pick<LoweredGlobal, "type" | "index">;

/** A function looks at its memory when it ends if it has allocated so many bytes. */
const LEAST_AT_END = 1 << 20;
/**
 * So many calls inside each other have to fit on the stack before anything moves. The collector's own go up to ten deep,
 * with larger frames: the optimized code of V8 needs the room of 80 to 96 such calls. A program that runs out of stack may
 * be called again (#9616), and no object may be on its way then.
 */
const CALLS_THAT_FIT = 256;
/** More than so many bytes move without copies (`compactor.ts`). */
const MOST_COPIED = 1 << 28;
/** In place of a type's number: the block has moved, and the other word of its header is the new address. */
const MOVED = 0;

/** `[address behind the last byte] -> [address of the next block]`. */
const blockEnd = (): Instr[] => [i32(7), op("i32.add"), i32(-8), op("i32.and")];
/** Up to so many bytes a loop over words is faster than the instruction for any number of them. */
const FEW_BYTES = 128;
/** `[] -> []`: copies `bytes`, a multiple of eight that is not zero, and may change the variable. */
function copyBlock(to: number, from: number, bytes: number): Instr[] {
  const word = { storage: "i64", offset: 0 } as const;
  const at = (block: number): Instr[] => [get(block), get(bytes), op("i32.add")];
  const words = loop([
    ...[get(bytes), op("i32.eqz"), LEAVE],
    ...[get(bytes), i32(8), op("i32.sub"), set(bytes)],
    ...[...at(to), ...at(from), ...load(word), ...store(word)],
  ]);
  const all = [get(to), get(from), get(bytes), op("memory.copy")];
  return [get(bytes), i32(FEW_BYTES), op("i32.gt_u"), when(all, [words])];
}

/** A variable the collector may have to change, because it can refer to an object that moves. */
export interface Variable {
  readonly type: ValType;
  readonly read: Instr;
  readonly write: Instr;
}

/** Objects from the first address on move, and a copy lies so many bytes behind its place. */
type HeapVariable = "from" | "shift";

export class Collector {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #allocator: BumpAllocator;
  readonly #roots: readonly Variable[];
  readonly #blocks: TypeSwitch;
  readonly #old: OldObjects;
  readonly #staticStart: number;
  readonly #caches: WeakRecords;
  readonly #compactor: Compactor;
  readonly #written: WrittenPlaces;
  /** Those that the program needs: none where nothing collects. */
  readonly #own: OwnGlobals<HeapVariable>;

  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    layouts: Layouts,
    allocator: BumpAllocator,
    globals: readonly ModuleVariable[],
    old: OldObjects,
    staticStart: number,
    caches: WeakRecords,
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#allocator = allocator;
    this.#roots = globals
      .filter(({ type }) => types.isReference(type))
      .map(({ type, index }) => ({ type, read: readGlobal(index), write: writeGlobal(index) }));
    this.#blocks = new TypeSwitch(types);
    this.#old = old;
    this.#staticStart = staticStart;
    this.#caches = caches;
    this.#own = new OwnGlobals(sink, "collect");
    this.#written = new WrittenPlaces(sink, types, old, {
      from: () => this.#own.read("from"),
      address: () => this.#moveAddress(),
      value: () => this.#moveValue(),
      follow: () => this.#follow(),
      then: () => this.#compactor.drain(),
    });
    this.#compactor = new Compactor(sink, allocator, {
      from: () => this.#own.read("from"),
      follow: () => call(this.#follow()),
      followOlder: () => this.#followOlder(),
      size: (block) => this.#blockSize([get(block), i32(BLOCK_HEADER.size), op("i32.add")]),
    });
  }

  /**
   * `[] -> []`, where a call of the host begins. The heap is collected while each of the globals `busy` is zero, and never
   * where they are undefined.
   */
  beforeCall(busy: readonly number[] | undefined): Instr[] {
    if (!busy) return [];
    const collect = [...this.isDue([this.#old.base]), when(this.collect([]))];
    return [
      ...[this.#allocator.top, this.#old.limit, op("i32.gt_u")],
      when(busy.reduce((then, index) => [readGlobal(index), op("i32.eqz"), when(then)], collect)),
    ];
  }
  /** `[] -> [i32]`: whether to `collect` what was allocated since the heap ended at `start`. See `due` in `old-objects.ts`. */
  isDue(start: readonly Instr[], isLeft: readonly Instr[] = [i32(0)]): Instr[] {
    return [...this.#old.due(start, isLeft), this.#own.write("from"), this.#own.read("from")];
  }
  /** `[] -> [i32]`: whether a function that ends has allocated much, when it began to run where the heap ended at `start`. */
  isMuchAtEnd(start: number): Instr[] {
    return [this.#allocator.top, get(start), op("i32.sub"), i32(LEAST_AT_END), op("i32.ge_u")];
  }

  /**
   * `[] -> []`, where that is due: what is in use moves together, and the rest goes. `live` are the variables of the running
   * function that are read again. Those of the functions that called it were filled before the heap ended at the start, so
   * they refer to nothing that moves.
   */
  collect(live: readonly Variable[]): Instr[] {
    const again: Instr = { op: "br_if", depth: 0 };
    const body = [...this.#moveVariables(live), call(this.#end()), again];
    return [call(this.#begin()), when([{ op: "loop", blockType: { kind: "empty" }, body }])];
  }
  #moveVariables(variables: readonly Variable[]): Instr[] {
    return variables.flatMap(({ type, read, write }) => [read, ...this.#moved(type), write]);
  }
  /** `[] -> [i32]`: whether there is room for the work. Without, everything stays where it is. */
  #begin(): number {
    const { top } = this.#allocator;
    return this.#sink.helper("__collect", [], [I32], [], () => [
      ...this.#testStack(),
      ...[top, this.#own.read("from"), op("i32.sub"), this.#own.write("shift")],
      ...[this.#own.read("shift"), i32(MOST_COPIED), op("i32.le_u")],
      // The copies take no more than what they are copied from.
      when([...this.#allocator.reserve([this.#own.read("shift")]), when([i32(1), op("return")])]),
      ...[this.#compactor.begin(), when([i32(1), op("return")])],
      ...[...this.#old.postpone(), i32(0)],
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
  /** `[] -> []`: `__follow` for the blocks from the address `first` pushes to `end`, with `then` behind each. */
  #followAll(block: number, first: readonly Instr[], end: readonly Instr[], then: readonly Instr[] = []): Instr[] {
    return [
      ...[...first, set(block)],
      loop([
        ...[get(block), ...end, op("i32.ge_u"), LEAVE],
        ...[get(block), call(this.#follow()), set(block), ...then],
      ]),
    ];
  }
  /** `[] -> []`: what the older objects refer to moves. Where the list says which of them matter, the others are not read. */
  #followOlder(): Instr {
    const block = 0;
    const { base, end, isListed, staticEnd } = this.#old;
    const from = this.#own.read("from");
    const then = this.#compactor.drain();
    const body = (): Instr[] => [
      ...[isListed, i32(0), op("i32.ne"), from, end, op("i32.ge_u"), op("i32.and")],
      when(
        [this.#written.move(), ...this.#followAll(block, [end], [from], then)],
        [
          ...this.#followAll(block, [i32(this.#staticStart)], staticEnd, then),
          ...this.#followAll(block, [base], [from], then),
        ],
      ),
    ];
    return call(this.#sink.helper("__follow_older", [], [], [I32], body));
  }
  /**
   * `[] -> [i32]`: the globals and what the older objects and the copies refer to moves, and the copies move to their
   * place. Answers whether all variables have to move once more.
   */
  #end(): number {
    const { top } = this.#allocator;
    const [from, shift] = [this.#own.read("from"), this.#own.read("shift")];
    const [copies, block] = [0, 1];
    return this.#sink.helper("__collect_rest", [], [I32], [I32, I32], () => [
      ...this.#moveVariables(this.#roots),
      this.#compactor.isActive,
      when(
        [this.#compactor.end(), when([i32(1), op("return")])],
        [
          ...[from, shift, op("i32.add"), set(copies), this.#followOlder()],
          ...this.#followAll(block, [get(copies)], [top]),
          ...[from, get(copies), top, get(copies), op("i32.sub"), op("memory.copy")],
          ...this.#allocator.release([top, shift, op("i32.sub")]),
        ],
      ),
      ...[...this.#old.settle(from), i32(0)],
    ]);
  }

  /** `[reference] -> [reference]`: where the object is in the end. It is copied when it has not been. */
  #moved(type: ValType): Instr[] {
    return [call(this.#types.isValue(type) ? this.#moveValue() : this.#moveAddress())];
  }
  /** `[address] -> [address]`: a copy lies `shift` bytes behind its place. Null and older objects stay. */
  #moveAddress(): number {
    const [from, shift] = [this.#own.read("from"), this.#own.read("shift")];
    const [address, bytes, copy] = [0, 1, 2];
    return this.#sink.helper("__move", [I32], [I32], [I32, I32], () => [
      ...[get(address), from, op("i32.le_u"), when([get(address), op("return")])],
      ...[this.#compactor.isActive, when([get(address), this.#compactor.moved(), op("return")])],
      ...[get(address), ...load(HEADER_TYPE), i32(MOVED), op("i32.eq")],
      when([get(address), ...load(HEADER_COUNT), op("return")]),
      ...[...this.#blockSize([get(address)]), set(bytes)],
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
  /** `[] -> [bytes]`: the size of the block of the object whose address `address` pushes, with the header. */
  #blockSize(address: readonly Instr[]): Instr[] {
    return [...address, call(this.#size()), ...blockEnd(), i32(BLOCK_HEADER.size), op("i32.add")];
  }
  /** `[jsvalue] -> [jsvalue]`. */
  #moveValue(): number {
    const value = 0;
    return this.#sink.helper("__move_value", [I64], [I64], [], () => [
      ...isAddress(this.#types.encoding, value),
      when(
        [
          ...[get(value), i64(-1n << 32n), op("i64.and")],
          ...[get(value), ...unboxAddress(), call(this.#moveAddress()), op("i64.extend_i32_u"), op("i64.or")],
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
      ...this.#ofType(address, (type) => this.#references(type, address)),
      ...[get(address), get(address), call(this.#size()), op("i32.add")],
      ...blockEnd(),
    ]);
  }
  /** `[] -> []`: `codeOf` the type of the block in `address`, and nothing for the block of a region, which has none. */
  #ofType(address: number, codeOf: (type: number) => Instr[]): Instr[] {
    const type = [get(address), ...load(HEADER_TYPE)];
    return [...type, when(this.#blocks.on(type, codeOf))];
  }
  /** `[] -> []`: the references of the block of `type` in `address` move. A cache loses them. */
  #references(type: number, address: number): Instr[] {
    if (this.#types.definition(type).kind === "array") return this.#elements(type, address);
    if (this.#types.role(type) === "cache") return this.#caches.empty(type, address);
    return this.#layouts
      .references(type)
      .flatMap(({ type: field, at }) => [
        ...[get(address), get(address), ...load(at)],
        ...[...this.#moved(field), ...store(at)],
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
        ...[get(at), get(end), op("i32.eq"), LEAVE],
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
      return [...[i32(REGION_SIZE), set(size)], ...[...this.#ofType(address, sizeOf), get(size)]];
    });
  }
}
