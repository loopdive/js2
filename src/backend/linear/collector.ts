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

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, I64, i32, i64, loop, op, readGlobal, set, tee, when, writeGlobal } from "./emit.js";
import type { LoweredGlobal } from "./function-lowering.js";
import type { MemoryAtEnd } from "./memory-at-end.js";
import type { ModuleSink } from "./module-sink.js";
import { HEADER_COUNT, HEADER_TYPE, type Layouts, load, store } from "./record-layout.js";
import { REGION_SIZE, type StaticImage } from "./static-image.js";
import { TypeSwitch } from "./type-switch.js";
import { isAddress, unboxAddress } from "./value-code.js";
import type { WeakRecords } from "./weak-records.js";

/** A function that has what it no longer keeps collected when it ends. */
export type CollectsAtEnd = Exclude<MemoryAtEnd, "gives back">;

type ModuleVariable = Pick<LoweredGlobal, "type" | "index">;

/**
 * The heap doubles before the collector looks at it again, and it grows by this many bytes at least. A collection before a
 * call reads everything the program keeps, one in a loop only what lies in front of the loop and what its passes made.
 */
const LEAST_GROWTH = { call: 1 << 22, loop: 1 << 20 } as const;
/**
 * A function looks at its memory when it ends if it has allocated so many bytes. In a recursion the garbage of each call
 * adds up. Any other function may have built what the program goes on using, and copying that takes nearly as long as
 * building it, so only much memory is worth it. A function around it sees what several have left.
 */
const LEAST_AT_END = { "collects in recursion": 1 << 20, collects: 1 << 25 } as const;
/** A loop's limit may stay as high as this, however small the heap is: up to there is always room for the copies. */
const SAFE_LIMIT = 1 << 30;
/**
 * The next collection before a call comes before this address where it can: it copies all that is in use, for which the
 * 4 GB have no room from 2 GB on, and the calls until then need some, too.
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

const firstLimit = (staticEnd: number, least: number): number => staticEnd + Math.max(least, staticEnd);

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

/** A variable the collector may have to change, because it can refer to an object that moves. */
export interface Variable {
  readonly type: ValType;
  readonly read: Instr;
  readonly write: Instr;
}

/** The collector's own globals, and what each starts with when the static objects end at `staticEnd`. */
const START = {
  /** Where the static objects end. */
  base: (staticEnd: number): number => staticEnd,
  /** Behind this address the heap is collected before a call of the host. */
  callLimit: (staticEnd: number): number => firstLimit(staticEnd, LEAST_GROWTH.call),
  /** Behind this address it is collected before a pass of a loop. */
  loopLimit: (staticEnd: number): number => firstLimit(staticEnd, LEAST_GROWTH.loop),
  /** So many bytes the last recursive function that collected had to keep. */
  kept: (): number => 0,
  /** So many bytes were allocated since then by recursive functions that have ended. */
  ended: (): number => 0,
  /** Where the heap ended when the last of them ended. */
  lastEnd: (): number => 0,
  /** Where the heap ended after the last collection at the end of a function that is not recursive (#10157). */
  settled: (): number => 0,
  /** So many bytes before that it kept. */
  survived: (): number => 0,
  /** So many such functions have ended since then that had allocated little else. */
  repeats: (): number => 0,
  /** Objects from this address on move. */
  from: (): number => 0,
  /** While objects move, a copy lies so many bytes behind its place. */
  shift: (): number => 0,
} as const;
type HeapVariable = keyof typeof START;

export class Collector {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #allocator: BumpAllocator;
  readonly #roots: readonly Variable[];
  readonly #blocks: TypeSwitch;
  readonly #static: Pick<StaticImage, "start" | "end">;
  readonly #caches: WeakRecords;
  /** Those that the program needs: none where nothing collects. */
  readonly #variables = new Map<HeapVariable, number>();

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
    this.#roots = globals
      .filter(({ type }) => types.isReference(type))
      .map(({ type, index }) => ({ type, read: readGlobal(index), write: writeGlobal(index) }));
    this.#blocks = new TypeSwitch(types);
    this.#static = image;
    this.#caches = caches;
  }

  #variable(name: HeapVariable): number {
    let index = this.#variables.get(name);
    if (index === undefined) {
      const init = [i32(START[name](this.#static.end))];
      index = this.#sink.addGlobal({ name: `__heap_${name}`, type: I32, mutable: name !== "base", init });
      this.#variables.set(name, index);
    }
    return index;
  }
  #read(name: HeapVariable): Instr {
    return readGlobal(this.#variable(name));
  }
  #write(name: HeapVariable): Instr {
    return writeGlobal(this.#variable(name));
  }

  /** The globals that change when the static data ends at `staticEnd` instead, and what they start with then. */
  startingAt(staticEnd: number): (readonly [global: number, value: number])[] {
    return [...this.#variables].map(([name, index]) => [index, START[name](staticEnd)]);
  }

  /** `[] -> [address]`: behind it a loop has the heap collected. */
  get loopLimit(): Instr {
    return this.#read("loopLimit");
  }

  /**
   * `[] -> []`, where a call of the host begins. The heap is collected while each of the globals `busy` is zero, and never
   * where they are undefined.
   */
  beforeCall(busy: readonly number[] | undefined): Instr[] {
    const collect = (globals: readonly number[]): Instr[] => [
      ...[this.#allocator.top, this.#read("callLimit"), op("i32.gt_u")],
      when(
        globals.reduce(
          (then, index) => [readGlobal(index), op("i32.eqz"), when(then)],
          this.#collect([this.#read("base")], [], "callLimit"),
        ),
      ),
    ];
    return [...(busy ? collect(busy) : []), ...(this.#variables.has("loopLimit") ? [this.lowerLoopLimit()] : [])];
  }
  /**
   * `[] -> []`, after memory was given back: a limit from a time when the heap was large may be so high that there is no
   * room for the copies any more. A lower one stays, so that a program that often needs as much is not collected each time.
   */
  lowerLoopLimit(): Instr {
    const next = 0;
    const limit = this.loopLimit;
    const body = (): Instr[] => [
      ...[limit, i32(SAFE_LIMIT), op("i32.le_u"), when([op("return")])],
      ...[
        ...this.#nextLimit("loop"),
        tee(next),
        i32(SAFE_LIMIT),
        get(next),
        i32(SAFE_LIMIT),
        op("i32.gt_u"),
        op("select"),
      ],
      ...[tee(next), limit, op("i32.lt_u"), when([get(next), this.#write("loopLimit")])],
    ];
    return call(this.#sink.helper("__lower_loop_limit", [], [], [I32], body));
  }

  /**
   * `[] -> [i32]`: whether the pass of a loop that began to run when the heap ended at `start` should collect. A loop
   * that has allocated less than half of the heap leaves it to one around it, which can free more, unless there would
   * soon be no room for the copies.
   */
  isDue(start: number): Instr[] {
    const { top } = this.#allocator;
    const allocated = 1;
    const isAtLeast = (bytes: Instr[]): Instr[] => [get(allocated), ...bytes, op("i32.ge_u")];
    const body = (): Instr[] => [
      ...[top, get(0), op("i32.sub"), set(allocated)],
      ...isAtLeast([get(0), this.#read("base"), op("i32.sub")]),
      ...[...isAtLeast(this.#rest(2)), op("i32.or")],
      ...[top, this.loopLimit, op("i32.gt_u"), op("i32.and")],
    ];
    return [get(start), call(this.#sink.helper("__collect_is_due", [I32], [I32], [I32], body))];
  }
  /** `[] -> [bytes]`: the addresses behind the heap, divided by `parts`. */
  #rest(parts: number): Instr[] {
    return [i32(0), this.#allocator.top, op("i32.sub"), i32(parts), op("i32.div_u")];
  }
  /**
   * `[] -> []`: collects what a loop has allocated since the heap ended at `start`. `live` are the variables that are read
   * again. Those of the functions that called this one were filled before, so they refer to nothing that moves.
   */
  inLoop(start: number, live: readonly Variable[]): Instr[] {
    return this.#collect([get(start)], live, "loopLimit");
  }

  /** `[] -> [i32]`: whether a function that ends has allocated much, when it began to run where the heap ended at `start`. */
  isMuchAtEnd(start: number, atEnd: CollectsAtEnd): Instr[] {
    return [this.#allocator.top, get(start), op("i32.sub"), i32(LEAST_AT_END[atEnd]), op("i32.ge_u")];
  }
  /** `[] -> [i32]`: whether it should collect then. `newest` pushes the highest address among its results. */
  isDueAtEnd(start: number, newest: readonly Instr[], atEnd: CollectsAtEnd): Instr[] {
    return atEnd === "collects in recursion"
      ? [get(start), this.#isDueInRecursion()]
      : [get(start), ...newest, this.#isDueAfterResult()];
  }
  /**
   * `[start, newest] -> [i32]`: whether at least half of the work is for what is new. The work is to read what lies in
   * front of `start`, unless there would soon be no room for the copies, and to copy what the function has allocated.
   *
   * New is what no collection at the end of a function has kept yet. What the last one kept was often the result of a
   * function that this one called, and nobody needs it any more. So it counts as new, unless it may be in the results of
   * this function, too. But something else may keep it, and each function around this one would copy it again. So only the
   * first, second, fourth, eighth and so on of them do.
   */
  #isDueAfterResult(): Instr {
    const { top } = this.#allocator;
    const [start, newest, allocated, survived, work] = [0, 1, 2, 3, 4];
    const [settled, repeats] = [this.#read("settled"), this.#read("repeats")];
    const isHalf = [get(work), i32(1), op("i32.shr_u"), op("i32.ge_u")];
    const body = (): Instr[] => [
      ...[top, get(start), op("i32.sub"), set(allocated)],
      ...[...this.#inFront(allocated), get(allocated), op("i32.add"), set(work)],
      // The last collection may have been in front of this function, or the heap may have shrunk since.
      ...[settled, get(start), op("i32.gt_u"), settled, top, op("i32.le_u"), op("i32.and")],
      when([
        ...[this.#read("survived"), get(allocated)],
        ...[this.#read("survived"), get(allocated)],
        op("i32.lt_u"),
        op("select"),
        set(survived),
      ]),
      ...[get(allocated), get(survived), op("i32.sub"), ...isHalf],
      when([i32(0), this.#write("repeats"), i32(1), op("return")]),
      ...[get(newest), get(start), op("i32.lt_u"), get(allocated), ...isHalf, op("i32.and")],
      when(
        [
          ...[repeats, i32(1), op("i32.add"), this.#write("repeats")],
          ...[repeats, repeats, i32(1), op("i32.sub"), op("i32.and"), op("i32.eqz")],
        ],
        [i32(0)],
        I32,
      ),
    ];
    return call(this.#sink.helper("__collect_is_due_at_end", [I32, I32], [I32], [I32, I32, I32], body));
  }
  /** `[] -> [bytes]`: what lies before the address in the first variable, or zero if there is little room behind the heap. */
  #inFront(allocated: number): Instr[] {
    const hasLittleRoom = [get(allocated), ...this.#rest(2), op("i32.ge_u")];
    return [i32(0), get(0), this.#read("base"), op("i32.sub"), ...hasLittleRoom, op("select")];
  }
  /**
   * `[start] -> [i32]`: the same for a recursive function (#10017). A function around it may collect more at once, so what
   * it has allocated has to be four times the work. The copies are perhaps as much as the last such function kept.
   *
   * What the functions allocated that have ended has to pay for the work, too. Otherwise a chain of calls returns that all
   * allocated before the last one ended, and probably nobody needs the memory any more.
   */
  #isDueInRecursion(): Instr {
    const { top } = this.#allocator;
    const [allocated, from, work] = [1, 2, 3];
    const [ended, lastEnd] = [this.#read("ended"), this.#read("lastEnd")];
    const body = (): Instr[] => [
      ...[top, get(0), op("i32.sub"), set(allocated)],
      // New is what lies behind the last end, or behind `start` when the last end was before or the heap has shrunk since.
      ...[lastEnd, get(0), lastEnd, get(0), op("i32.sub"), get(allocated), op("i32.le_u"), op("select"), set(from)],
      ...[ended, top, get(from), op("i32.sub"), op("i32.add"), this.#write("ended"), top, this.#write("lastEnd")],
      ...this.#inFront(allocated),
      ...[this.#read("kept"), i32(1), op("i32.shl"), op("i32.add"), set(work)],
      ...[get(allocated), i32(2), op("i32.shr_u"), get(work), op("i32.ge_u")],
      ...[ended, get(work), op("i32.ge_u"), op("i32.and")],
    ];
    return call(this.#sink.helper("__collect_is_due_in_recursion", [I32], [I32], [I32, I32, I32], body));
  }
  /** `[] -> []`: collects what a function that ends has allocated. `results` are its variables that are read again. */
  atEnd(start: number, results: readonly Variable[], atEnd: CollectsAtEnd): Instr[] {
    const { top } = this.#allocator;
    const kept = [top, get(start), op("i32.sub")];
    const noted =
      atEnd === "collects in recursion"
        ? [...kept, this.#write("kept"), i32(0), this.#write("ended"), top, this.#write("lastEnd")]
        : [...kept, this.#write("survived"), top, this.#write("settled")];
    return [...this.#move([get(start)], results), ...noted, this.lowerLoopLimit()];
  }

  #collect(from: Instr[], live: readonly Variable[], limit: HeapVariable): Instr[] {
    return [
      ...this.#move(from, live),
      ...(limit === "callLimit" ? [this.#nextCallLimit()] : this.#nextLimit("loop")),
      this.#write(limit),
    ];
  }
  /** `[] -> []`: what is in use behind the address `from` pushes moves together, and the rest goes. */
  #move(from: Instr[], live: readonly Variable[]): Instr[] {
    return [...from, call(this.#begin()), when([...this.#moveVariables(live), call(this.#end())])];
  }
  #moveVariables(variables: readonly Variable[]): Instr[] {
    return variables.flatMap(({ type, read, write }) => [read, ...this.#moved(type), write]);
  }
  /** `[from] -> [i32]`: the globals move. Answers zero without room for the copies; then everything stays where it is. */
  #begin(): number {
    const { top } = this.#allocator;
    return this.#sink.helper("__collect", [I32], [I32], [], () => [
      ...this.#testStack(),
      ...[get(0), this.#write("from"), top, get(0), op("i32.sub"), this.#write("shift")],
      // The copies take no more than what they are copied from.
      ...[...this.#allocator.reserve([this.#read("shift")]), op("i32.eqz"), when([i32(0), op("return")])],
      ...[...this.#moveVariables(this.#roots), i32(1)],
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
  /** `[] -> []`: what the older objects and the copies refer to moves, and the copies move to their place. */
  #end(): number {
    const { top } = this.#allocator;
    const [from, shift] = [this.#read("from"), this.#read("shift")];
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
      ...follow(i32(this.#static.start), from),
      ...follow(get(copies), top),
      ...[from, get(copies), top, get(copies), op("i32.sub"), op("memory.copy")],
      ...this.#allocator.release([top, shift, op("i32.sub")]),
    ]);
  }
  /** `[] -> [address]`: where the heap has doubled, but as much room as it grows by, and more, is left. */
  #nextLimit(before: keyof typeof LEAST_GROWTH): Instr[] {
    const { top } = this.#allocator;
    const [growth, room] = [0, 1];
    const body = (): Instr[] => [
      ...[top, get(growth), top, get(growth), op("i32.gt_u"), op("select"), set(growth)],
      ...[...this.#rest(3), set(room)],
      ...[get(growth), get(room), get(growth), get(room), op("i32.lt_u"), op("select"), top, op("i32.add")],
    ];
    return [i32(LEAST_GROWTH[before]), call(this.#sink.helper("__next_limit", [I32], [I32], [I32], body))];
  }

  /** `[] -> [address]`: the same before {@link LAST_LIMIT}, but a little room is left in any case. */
  #nextCallLimit(): Instr {
    const [next, last] = [0, 1];
    const body = (): Instr[] => [
      ...[this.#allocator.top, i32(LEAST_GROWTH.call), op("i32.add"), tee(last)],
      ...[i32(LAST_LIMIT), get(last), i32(LAST_LIMIT), op("i32.gt_u"), op("select"), set(last)],
      ...[...this.#nextLimit("call"), tee(next), get(last), get(next), get(last), op("i32.lt_u"), op("select")],
    ];
    return call(this.#sink.helper("__next_call_limit", [], [I32], [I32, I32], body));
  }

  /** `[reference] -> [reference]`: where the object is in the end. It is copied when it has not been. */
  #moved(type: ValType): Instr[] {
    return [call(this.#types.isValue(type) ? this.#moveValue() : this.#moveAddress())];
  }
  /** `[address] -> [address]`: a copy lies `shift` bytes behind its place. Null and older objects stay. */
  #moveAddress(): number {
    const [from, shift] = [this.#read("from"), this.#read("shift")];
    const [address, bytes, copy] = [0, 1, 2];
    return this.#sink.helper("__move", [I32], [I32], [I32, I32], () => [
      ...[get(address), from, op("i32.le_u"), when([get(address), op("return")])],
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
      return [...[i32(REGION_SIZE), set(size)], ...[...this.#ofType(address, sizeOf), get(size)]];
    });
  }
}
