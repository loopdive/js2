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
import { copyBlock } from "./copy-block.js";
import { Compactor } from "./compactor.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, I64, i64, LEAVE, loop, op, readGlobal, set, tee, when, writeGlobal } from "./emit.js";
import type { MemoryAtEnd } from "./memory-at-end.js";
import type { ModuleSink } from "./module-sink.js";
import { OwnGlobals } from "./own-globals.js";
import type { Roots } from "./program-globals.js";
import { HEADER_COUNT, HEADER_TYPE, type FieldLayout, type Layouts, load, store } from "./record-layout.js";
import { referenceRun } from "./reference-run.js";
import { REGION_SIZE, type StaticImage } from "./static-image.js";
import { TypeSwitch } from "./type-switch.js";
import { isAddress, unboxAddress } from "./value-code.js";
import type { WeakRecords } from "./weak-records.js";

/** A function that has what it no longer keeps collected when it ends. */
export type CollectsAtEnd = Exclude<MemoryAtEnd, "gives back">;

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
const LEAST_AT_END = { "collects in recursion": 1 << 20, collects: 1 << 24 } as const;
/**
 * A function that is not recursive leaves its garbage while the heap is smaller than so many times what is in use in front
 * of it. Its end would mostly read and move what stays, and often no more memory is needed after it (#10793).
 */
const SIZE_AT_END = 4;
/**
 * A loop's limit may stay as high as this, however small the heap is. In a larger heap a function that ends leaves its
 * garbage only until the heap has grown by half of what is in use, or of the addresses that are left (#10896).
 */
const SAFE_LIMIT = 1 << 30;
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

const maximum = (a: Instr, b: Instr): Instr[] => [a, b, a, b, op("i32.gt_u"), op("select")];
const minimum = (a: Instr, b: Instr): Instr[] => [a, b, a, b, op("i32.lt_u"), op("select")];

const firstLimit = (staticEnd: number, least: number): number => staticEnd + Math.max(least, staticEnd);

/** `[address behind the last byte] -> [address of the next block]`. */
const blockEnd = (): Instr[] => [i32(7), op("i32.add"), i32(-8), op("i32.and")];
/** A variable the collector may have to change, because it can refer to an object that moves. */
export interface Variable {
  readonly type: ValType;
  readonly read: Instr;
  readonly write: Instr;
}

/** The collector's own globals, and what each starts with when the static objects end at `staticEnd`. */
const START = {
  /** Highest literal payload written with a reference since the start image was built. */
  textThrough: (): number => 0,
  /** Where the static objects end. */
  base: (staticEnd: number): number => staticEnd,
  /** Behind this address the heap is collected before a call of the host. */
  callLimit: (staticEnd: number): number => firstLimit(staticEnd, LEAST_GROWTH.call),
  /** Behind this address it is collected before a pass of a loop. */
  loopLimit: (staticEnd: number): number => firstLimit(staticEnd, LEAST_GROWTH.loop),
  /** At most so many bytes were in use after the last collection. Garbage that a function has left does not count. */
  inUse: (staticEnd: number): number => staticEnd,
  /** Minimum growth before a loop collects again, bounded by half the copying budget. */
  growth: (): number => LEAST_GROWTH.loop,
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
  readonly #globals: Roots;
  readonly #blocks: TypeSwitch;
  readonly #static: StaticImage;
  readonly #caches: WeakRecords;
  readonly #compactor: Compactor;
  /** Those that the program needs: none where nothing collects. */
  readonly #own: OwnGlobals<HeapVariable>;

  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    layouts: Layouts,
    allocator: BumpAllocator,
    globals: Roots,
    image: StaticImage,
    caches: WeakRecords,
  ) {
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#allocator = allocator;
    this.#globals = globals;
    this.#blocks = new TypeSwitch(types);
    this.#static = image;
    this.#caches = caches;
    this.#own = new OwnGlobals(sink, "heap", (name) => START[name](image.end));
    this.#compactor = new Compactor(sink, allocator, {
      from: () => this.#own.read("from"),
      follow: () => call(this.#block("follow")),
      start: image.start,
      followRange: (block, first, end) => this.#followAll(block, first, end),
      size: (block) => this.#blockSize([get(block), i32(BLOCK_HEADER.size), op("i32.add")]),
    });
  }

  /** The globals that change when the static data ends at `staticEnd` instead, and what they start with then. */
  startingAt(staticEnd: number): (readonly [global: number, value: number])[] {
    return [...this.#own.indices].map(([name, index]) => [index, START[name](staticEnd)]);
  }

  /** `[] -> [address]`: behind it a loop has the heap collected. */
  get loopLimit(): Instr {
    return this.#own.read("loopLimit");
  }

  /**
   * `[] -> []`, where a call of the host begins. The heap is collected while each of the globals `busy` is zero, and never
   * where they are undefined.
   */
  beforeCall(busy: readonly number[] | undefined): Instr[] {
    const collect = (globals: readonly number[]): Instr[] => [
      ...[this.#allocator.top, this.#own.read("callLimit"), op("i32.gt_u")],
      when(
        globals.reduce(
          (then, index) => [readGlobal(index), op("i32.eqz"), when(then)],
          this.#collect([this.#own.read("base")], [], "callLimit"),
        ),
      ),
    ];
    return [...(busy ? collect(busy) : []), ...(this.#own.indices.has("loopLimit") ? [this.lowerLoopLimit()] : [])];
  }
  /**
   * `[] -> []`, after memory was given back: a limit from a time when the heap was large may be so high that the
   * loops would fill nearly all addresses. A lower one stays, so that a program that often needs as much is not collected each time.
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
      ...[tee(next), limit, op("i32.lt_u"), when([get(next), this.#own.write("loopLimit")])],
    ];
    return call(this.#sink.helper("__lower_loop_limit", [], [], [I32], body));
  }

  /**
   * `[] -> [i32]`: whether the pass of a loop that began to run when the heap ended at `start` should collect. A loop
   * that has allocated less than half of the heap leaves it to one around it, which can free more, unless there would
   * soon be little room left.
   */
  isDue(start: number): Instr[] {
    const { top } = this.#allocator;
    const allocated = 1;
    const isAtLeast = (bytes: Instr[]): Instr[] => [get(allocated), ...bytes, op("i32.ge_u")];
    const body = (): Instr[] => [
      ...[top, get(0), op("i32.sub"), set(allocated)],
      ...isAtLeast(this.#older(0)),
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
   * front of `start`, unless there would soon be little room left, and to copy what the function has allocated.
   *
   * New is what no collection at the end of a function has kept yet. What the last one kept was often the result of a
   * function that this one called, and nobody needs it any more. So it counts as new, unless it may be in the results of
   * this function, too. But something else may keep it, and each function around this one would copy it again. So only the
   * first, second, fourth, eighth and so on of them do.
   */
  #isDueAfterResult(): Instr {
    const { top } = this.#allocator;
    const [start, newest, allocated, survived, work] = [0, 1, 2, 3, 4];
    const [settled, repeats, inUse] = [this.#own.read("settled"), this.#own.read("repeats"), this.#own.read("inUse")];
    const isHalf = [get(work), i32(1), op("i32.shr_u"), op("i32.ge_u")];
    const body = (): Instr[] => [
      ...[top, i32(SAFE_LIMIT), op("i32.lt_u")],
      when(
        // What the last collection kept behind `start` was often a result that nobody needs any more.
        [top, i32(SIZE_AT_END), op("i32.div_u"), ...minimum(inUse, get(start)), op("i32.lt_u")],
        // In a large heap each collection takes long, and one shortly after another has little to find.
        [
          ...[top, inUse, op("i32.sub"), tee(allocated), inUse, i32(1), op("i32.shr_u"), op("i32.lt_u")],
          ...[get(allocated), ...this.#rest(2), op("i32.lt_u"), op("i32.and")],
        ],
        I32,
      ),
      when([i32(0), op("return")]),
      ...[top, get(start), op("i32.sub"), set(allocated)],
      // A smaller inner phase can use the space just reclaimed. Always reconsider
      // the outer region, or a heap that shrank below the previous start.
      ...[get(start), this.#own.read("from"), op("i32.gt_u")],
      ...[top, this.#own.read("from"), op("i32.sub"), this.#own.read("growth"), op("i32.lt_u"), op("i32.and")],
      ...[get(allocated), ...this.#rest(2), op("i32.lt_u"), op("i32.and"), when([i32(0), op("return")])],
      ...[...this.#inFront(allocated), get(allocated), op("i32.add"), set(work)],
      // The last collection may have been in front of this function, or the heap may have shrunk since.
      ...[settled, get(start), op("i32.gt_u"), settled, top, op("i32.le_u"), op("i32.and")],
      when([
        ...[this.#own.read("survived"), get(allocated)],
        ...[this.#own.read("survived"), get(allocated)],
        op("i32.lt_u"),
        op("select"),
        set(survived),
      ]),
      ...[get(allocated), get(survived), op("i32.sub"), ...isHalf],
      when([i32(0), this.#own.write("repeats"), i32(1), op("return")]),
      ...[get(newest), get(start), op("i32.lt_u"), get(allocated), ...isHalf, op("i32.and")],
      when(
        [
          ...[repeats, i32(1), op("i32.add"), this.#own.write("repeats")],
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
    return [i32(0), ...this.#older(0), ...hasLittleRoom, op("select")];
  }
  /**
   * `[] -> [bytes]`: what a collection behind the address in `start` reads of older objects. The objects that the program
   * begins with are among them (#10749), and they can be many when its start ran while compiling.
   */
  #older(start: number): Instr[] {
    return [get(start), i32(this.#static.textEnd), op("i32.sub")];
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
    const [ended, lastEnd] = [this.#own.read("ended"), this.#own.read("lastEnd")];
    const body = (): Instr[] => [
      ...[top, get(0), op("i32.sub"), set(allocated)],
      // New is what lies behind the last end, or behind `start` when the last end was before or the heap has shrunk since.
      ...[lastEnd, get(0), lastEnd, get(0), op("i32.sub"), get(allocated), op("i32.le_u"), op("select"), set(from)],
      ...[
        ended,
        top,
        get(from),
        op("i32.sub"),
        op("i32.add"),
        this.#own.write("ended"),
        top,
        this.#own.write("lastEnd"),
      ],
      ...this.#inFront(allocated),
      ...[this.#own.read("kept"), i32(1), op("i32.shl"), op("i32.add"), set(work)],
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
        ? [...kept, this.#own.write("kept"), i32(0), this.#own.write("ended"), top, this.#own.write("lastEnd")]
        : [...kept, this.#own.write("survived"), top, this.#own.write("settled")];
    return [...this.#move([get(start)], results), ...noted, this.lowerLoopLimit()];
  }

  #collect(from: Instr[], live: readonly Variable[], limit: HeapVariable): Instr[] {
    return [
      ...this.#move(from, live, limit === "loopLimit"),
      ...this.#nextLimit(limit === "callLimit" ? "call" : "loop"),
      this.#own.write(limit),
    ];
  }
  /** `[] -> []`: what is in use behind the address `from` pushes moves together, and the rest goes. */
  #move(from: Instr[], live: readonly Variable[], inLoop = false): Instr[] {
    const again: Instr = { op: "br_if", depth: 0 };
    const body = [...this.#moveVariables(live), call(this.#end()), again];
    // Only repeated loop collections can use the preceding iteration's reclaimed space as a guide.
    return [
      ...from,
      call(this.#begin()),
      when([{ op: "loop", blockType: { kind: "empty" }, body }]),
      ...(inLoop ? [] : this.#resetGrowth()),
      this.#noteInUse(),
    ];
  }
  /** `[] -> []`, after a collection: all that is left behind `from` is in use, and in front of it no more than before. */
  #noteInUse(): Instr {
    const [from, inUse] = [this.#own.read("from"), this.#own.read("inUse")];
    const body = (): Instr[] => [
      ...minimum(from, inUse),
      ...[this.#allocator.top, from, op("i32.sub"), op("i32.add"), this.#own.write("inUse")],
    ];
    return call(this.#sink.helper("__note_in_use", [], [], [], body));
  }
  #resetGrowth(): Instr[] {
    return [i32(LEAST_GROWTH.loop), this.#own.write("growth")];
  }
  #moveVariables(variables: readonly Variable[]): Instr[] {
    return variables.flatMap(({ type, read, write }) => [read, ...this.#moved(type), write]);
  }
  /** `[from] -> [i32]`: whether there is room for the work. Without, everything stays where it is. */
  #begin(): number {
    const { top } = this.#allocator;
    return this.#sink.helper("__collect", [I32], [I32], [], () => [
      ...this.#testStack(),
      ...[get(0), this.#own.write("from"), top, get(0), op("i32.sub"), this.#own.write("shift")],
      ...[this.#own.read("shift"), i32(MOST_COPIED), op("i32.le_u")],
      // The copies take no more than what they are copied from.
      when([...this.#allocator.reserve([this.#own.read("shift")]), when([i32(1), op("return")])]),
      ...this.#resetGrowth(),
      this.#compactor.begin(),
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
  /** Literal memo fields can change even outside an active allocation region. */
  textWritten(type: number, target: number): Instr[] {
    if (!this.#static.mayWriteText(type)) return [];
    // A reused library can serve different image lengths. Only the helper embeds the boundary.
    const note = this.#sink.helper("__note_text_write", [I32], [], [], () => [
      ...[get(0), i32(this.#static.textEnd), op("i32.lt_u")],
      ...[get(0), this.#own.read("textThrough"), op("i32.gt_u"), op("i32.and")],
      when([get(0), this.#own.write("textThrough")]),
    ]);
    return [get(target), call(note)];
  }
  /** Initial references point into permanent storage. The last written payload includes its own header. */
  #followOlder(block: number, from: Instr): Instr[] {
    const { start, textEnd } = this.#static;
    const text = textEnd === start ? [] : this.#followAll(block, i32(start), this.#own.read("textThrough"));
    return [...text, ...this.#followAll(block, i32(textEnd), from)];
  }
  /** `[] -> []`: `__follow` for the blocks from the address `first` pushes to `end`. */
  #followAll(block: number, first: Instr, end: Instr): Instr[] {
    return [
      ...[first, set(block)],
      loop([get(block), end, op("i32.ge_u"), LEAVE, get(block), call(this.#block("follow")), set(block)]),
    ];
  }
  /**
   * `[] -> [i32]`: the globals and what the older objects and the copies refer to moves, and the copies move to their place. Answers
   * whether all variables have to move once more.
   */
  #end(): number {
    const { top } = this.#allocator;
    const [from, shift] = [this.#own.read("from"), this.#own.read("shift")];
    const [copies, block] = [0, 1];
    const roots = (): Variable[] =>
      this.#globals.roots.map(({ type, index }) => ({ type, read: readGlobal(index), write: writeGlobal(index) }));
    return this.#sink.rootVisitor("__collect_rest", [], [I32], [I32, I32], () => [
      ...this.#moveVariables(roots()),
      ...[this.#compactor.isActive, when([this.#compactor.end(), op("return")])],
      ...[from, shift, op("i32.add"), set(copies)],
      ...this.#followOlder(block, from),
      ...this.#followAll(block, get(copies), top),
      ...[from, get(copies), top, get(copies), op("i32.sub"), op("memory.copy")],
      ...this.#allocator.release([top, shift, op("i32.sub")]),
      // The copies began at the old top. Reuse up to half of the recovered bytes.
      ...[get(copies), top, op("i32.sub"), i32(1), op("i32.shr_u"), set(block)],
      ...maximum(get(block), i32(LEAST_GROWTH.loop)),
      this.#own.write("growth"),
      i32(0),
    ]);
  }
  /** `[] -> [address]`: where the heap has doubled, but as much room as it grows by, and more, is left. */
  #nextLimit(before: keyof typeof LEAST_GROWTH): Instr[] {
    const { top } = this.#allocator;
    const [growth, room] = [0, 1];
    const body = (): Instr[] => [
      ...maximum(top, get(growth)),
      set(growth),
      ...[...this.#rest(3), set(room)],
      ...[...minimum(get(growth), get(room)), top, op("i32.add")],
    ];
    const least = before === "loop" ? this.#own.read("growth") : i32(LEAST_GROWTH.call);
    return [least, call(this.#sink.helper("__next_limit", [I32], [I32], [I32], body))];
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
    return [...address, call(this.#block("size")), ...blockEnd(), i32(BLOCK_HEADER.size), op("i32.add")];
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

  /** `[] -> []`: the references of the block of `type` in `address` move. A cache loses them. */
  #references(type: number, address: number): Instr[] {
    if (this.#types.definition(type).kind === "array") return this.#elements(type, address);
    if (this.#types.role(type) === "cache") return this.#caches.empty(type, address);
    const fields = this.#layouts.references(type);
    const out: Instr[] = [];
    for (let i = 0; i < fields.length; ) {
      const { type: field, at } = fields[i]!;
      const width = this.#types.isValue(field) ? 8 : 4;
      const run = referenceRun(fields, i, width);
      if (!run) {
        out.push(...this.#followField(address, field, at));
        i++;
        continue;
      }
      const { stride, slots, count } = run;
      const suffix = stride === width ? "" : "_" + slots;
      const each = this.#sink.helper("__follow_fields_" + at.storage + suffix, [I32, I32], [], [], () => [
        get(0),
        get(1),
        op("i32.add"),
        set(1),
        this.#scan(
          stride,
          Array.from({ length: slots }, (_, j) =>
            this.#followField(0, field, { storage: at.storage, offset: j * width }),
          ).flat(),
        ),
      ]);
      out.push(get(address), i32(at.offset), op("i32.add"), i32(count * stride), call(each));
      i += count * slots;
    }
    return out;
  }

  /** Local 0 is the cursor. Local 1 is the exclusive end. The loop
   * only dereferences the slots in the current group. */
  #scan(stride: number, body: Instr[]): Instr {
    return loop([get(0), get(1), op("i32.eq"), LEAVE, ...body, get(0), i32(stride), op("i32.add"), set(0)]);
  }

  /** An address no higher than the start stays put, even in a tagged value. The low word alone can rule out a move. */
  #followField(address: number, field: ValType, at: FieldLayout): Instr[] {
    const move = [get(address), get(address), ...load(at), ...this.#moved(field), ...store(at)];
    return [
      get(address),
      ...load({ storage: "i32", offset: at.offset }),
      this.#own.read("from"),
      op("i32.gt_u"),
      when(move),
    ];
  }
  #elements(type: number, address: number): Instr[] {
    const { element } = this.#types.sequence(type);
    if (!this.#types.isReference(element)) return [];
    const { elements, elementSize, length } = this.#layouts.sequence(type);
    const [at, end] = [0, 1];
    const each = this.#sink.helper(`__follow_${elements.storage}`, [I32], [], [I32], () => [
      ...[get(at), get(at), ...load(length), i32(elementSize), op("i32.mul"), op("i32.add"), set(end)],
      this.#scan(elementSize, this.#followField(0, element, elements)),
    ]);
    return [get(address), call(each)];
  }

  /** Size takes a payload address and returns its byte length. Follow walks a block and returns the next header. */
  #block(mode: "size" | "follow"): number {
    const follow = mode === "follow";
    const [address, size] = [0, 1];
    return this.#sink.helper(follow ? "__follow" : "__size_of", [I32], [I32], [I32], () => {
      const tag = [get(address), ...load(HEADER_TYPE)];
      const visit = (type: number) => [
        ...(follow ? this.#references(type, address) : []),
        ...this.#payloadBytes(type, address),
        set(size),
      ];
      return [
        ...(follow ? [get(address), i32(BLOCK_HEADER.size), op("i32.add"), set(address)] : []),
        // A region has type zero and no references.
        ...[i32(REGION_SIZE), set(size), ...tag, when(this.#blocks.on(tag, visit))],
        ...(follow ? [get(address), get(size), op("i32.add"), ...blockEnd()] : [get(size)]),
      ];
    });
  }

  #payloadBytes(type: number, address: number): Instr[] {
    if (this.#types.definition(type).kind !== "array") return [i32(this.#layouts.record(type).size)];
    const { elements, elementSize, length } = this.#layouts.sequence(type);
    return [get(address), ...load(length), i32(elementSize), op("i32.mul"), i32(elements.offset), op("i32.add")];
  }
}
