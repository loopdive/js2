// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10191) Moves what is in use together without room for copies of it, for the collector (`collector.ts`).
//
// It visits the references to objects that may move twice. The first time marks the objects in use: a bitmap
// has a bit for each eight bytes of the heap, and those of an object in use are set. Then the place of each object is
// known: the bytes in use before it. So the second time writes the new addresses, and moves each object down in the order
// of the addresses, over what is not in use any more.
//
// The bitmap, a table with the bytes in use before each of its words, and a stack lie behind the heap. The first two take
// a 43rd of its size. The stack has the objects that are marked and whose references are not. Where it has no room, all
// marked objects are read once more.

import type { Instr } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import { call, get, I32, i32, I64, i64, LEAVE, loop, op, set, tee, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { OwnGlobals } from "./own-globals.js";
import { load, store } from "./record-layout.js";

const WORD = { storage: "i32", offset: 0 } as const;
const BITS = { storage: "i64", offset: 0 } as const;
/** `2 ** n` bytes of the heap have a bit, and a word of the bitmap. */
const BIT = 3;
const BIT_WORD = 9;
/** Such a word has `2 ** n` bytes, and so has one of the table. */
const LOG_SIZE = { bitmap: 3, table: 2 } as const;
const BITS_SIZE = 1 << LOG_SIZE.bitmap;
const WORD_SIZE = 1 << LOG_SIZE.table;
/** The stack grows by so many bytes. */
const STACK_STEP = 1 << 16;

/** What the compactor does now, if anything. */
const MARKING = 1;
const MOVING = 2;

/** What it needs to know about the heap. */
export interface Heap {
  /** `[] -> [address]`: the objects behind it may move. */
  readonly from: () => Instr;
  /** `[block] -> [next block]`: `__move` for what the block refers to. */
  readonly follow: () => Instr;
  /** Where the first older block begins. */
  readonly start: number;
  /** Visit all blocks from first up to but excluding end. */
  readonly followRange: (block: number, first: Instr, end: Instr) => Instr[];
  /** `[] -> [bytes]`: the size of the block in the local. */
  readonly size: (block: number) => Instr[];
}

type Variable = "phase" | "bitmap" | "table" | "stack" | "stackEnd" | "missed" | "sawReference" | "gapStart" | "gapEnd";

export class Compactor {
  readonly #sink: ModuleSink;
  readonly #allocator: BumpAllocator;
  readonly #heap: Heap;
  readonly #own: OwnGlobals<Variable>;

  constructor(sink: ModuleSink, allocator: BumpAllocator, heap: Heap) {
    this.#sink = sink;
    this.#allocator = allocator;
    this.#heap = heap;
    this.#own = new OwnGlobals(sink, "compact");
  }

  /** `[] -> [i32]`: whether it is at work. */
  get isActive(): Instr {
    return this.#own.read("phase");
  }

  /** `[] -> [i32]`: whether there is room for the tables. Then each reference has to go through `moved` twice. */
  begin(): Instr {
    const { top } = this.#allocator;
    const [words, bytes] = [0, 1];
    // Without any stack, each pass over all marked objects could mark only one more.
    const needed = [get(bytes), i32(STACK_STEP), op("i32.add")];
    const body = (): Instr[] => [
      ...[top, this.#heap.from(), op("i32.sub"), i32((1 << BIT_WORD) - 1), op("i32.add")],
      ...[i32(BIT_WORD), op("i32.shr_u")],
      ...[tee(words), i32(BITS_SIZE + WORD_SIZE), op("i32.mul"), i32(7), op("i32.add"), i32(-8), op("i32.and")],
      ...[set(bytes), ...this.#allocator.reserve(needed), op("i32.eqz"), when([i32(0), op("return")])],
      ...[...this.#allocator.claim(get(bytes)), this.#own.write("bitmap")],
      ...[this.#own.read("bitmap"), get(words), i32(LOG_SIZE.bitmap), op("i32.shl"), op("i32.add")],
      this.#own.write("table"),
      ...[top, this.#own.write("stack"), top, this.#own.write("stackEnd")],
      ...[i32(MARKING), this.#own.write("phase"), i32(1)],
    ];
    return call(this.#sink.helper("__compact", [], [I32], [I32, I32], body));
  }

  /** `[address] -> [address]`: an object that may move is marked, or its new address is the result. */
  moved(): Instr {
    const address = 0;
    const isMarking = [this.#own.read("phase"), i32(MARKING), op("i32.eq")];
    const block = [get(address), i32(BLOCK_HEADER.size), op("i32.sub")];
    const body = (): Instr[] => [
      ...isMarking,
      when(
        // Even a target already marked through another root needs its address updated here.
        [i32(1), this.#own.write("sawReference"), ...block, this.#mark(), get(address)],
        [...block, this.#place(), i32(BLOCK_HEADER.size), op("i32.add")],
        I32,
      ),
    ];
    return call(this.#sink.helper("__compact_reference", [I32], [I32], [], body));
  }

  /** `[] -> [i32]`: behind the last reference. Answers whether all have to come once more. */
  end(): Instr {
    const body = (): Instr[] => [
      ...[this.#own.read("phase"), i32(MARKING), op("i32.eq")],
      when([...[this.#markAll(), this.#fillTable(), i32(MOVING), this.#own.write("phase")], ...[i32(1), op("return")]]),
      ...[this.#moveAll(), i32(0), this.#own.write("phase"), i32(0)],
    ];
    return call(this.#sink.helper("__compact_end", [], [I32], [], body));
  }

  /** `[] -> [address]`: the word of the bitmap or table for the block. */
  #wordOf(name: keyof typeof LOG_SIZE, block: number): Instr[] {
    const index = [get(block), this.#heap.from(), op("i32.sub"), i32(BIT_WORD), op("i32.shr_u")];
    return [this.#own.read(name), ...index, i32(LOG_SIZE[name]), op("i32.shl"), op("i32.add")];
  }
  /** `[] -> [i64]`: which bit of its word is the block's first. */
  #bitOf(block: number): Instr[] {
    const bit = [get(block), this.#heap.from(), op("i32.sub"), i32(BIT), op("i32.shr_u")];
    return [...bit, op("i64.extend_i32_u"), i64(63n), op("i64.and")];
  }
  /** `[] -> [i32]` */
  #isMarked(block: number): Instr[] {
    const bits = [...this.#wordOf("bitmap", block), ...load(BITS)];
    return [...bits, ...this.#bitOf(block), op("i64.shr_u"), op("i32.wrap_i64"), i32(1), op("i32.and")];
  }
  /** `[block] -> [address]`: where the block is in the end. */
  #place(): Instr {
    const block = 0;
    const before = [i64(1n), ...this.#bitOf(block), op("i64.shl"), i64(1n), op("i64.sub")];
    const body = (): Instr[] => [
      ...[this.#heap.from(), ...this.#wordOf("table", block), ...load(WORD), op("i32.add")],
      ...[...this.#wordOf("bitmap", block), ...load(BITS), ...before, op("i64.and"), op("i64.popcnt")],
      ...[op("i32.wrap_i64"), i32(BIT), op("i32.shl"), op("i32.add")],
    ];
    return call(this.#sink.helper("__compact_place", [I32], [I32], [], body));
  }

  /** `[block] -> []`: the block is in use. */
  #mark(): Instr {
    const { top } = this.#allocator;
    const [block, bits, word, first, count] = [0, 1, 2, 3, 4];
    const stackEnd = this.#own.read("stackEnd");
    const body = (): Instr[] => [
      ...[...this.#isMarked(block), when([op("return")])],
      ...[...this.#heap.size(block), i32(BIT), op("i32.shr_u"), op("i64.extend_i32_u"), set(bits)],
      ...[...this.#wordOf("bitmap", block), set(word), ...this.#bitOf(block), set(first)],
      loop([
        // As many bits as the block still has and the word has room for.
        ...[get(bits), i64(64n), get(first), op("i64.sub"), tee(count)],
        ...[get(bits), get(count), op("i64.lt_u"), op("select"), set(count)],
        ...[get(word), get(word), ...load(BITS), i64(-1n), i64(64n), get(count), op("i64.sub"), op("i64.shr_u")],
        ...[get(first), op("i64.shl"), op("i64.or"), ...store(BITS)],
        ...[get(bits), get(count), op("i64.sub"), tee(bits), op("i64.eqz"), LEAVE],
        ...[get(word), i32(BITS_SIZE), op("i32.add"), set(word), i64(0n), set(first)],
      ]),
      ...[stackEnd, top, op("i32.eq")],
      when([
        ...[...this.#allocator.reserve([i32(STACK_STEP)]), op("i32.eqz")],
        when([i32(1), this.#own.write("missed"), op("return")]),
        ...[...this.#allocator.claim(i32(STACK_STEP)), op("drop")],
      ]),
      ...[stackEnd, get(block), ...store(WORD), stackEnd, i32(WORD_SIZE), op("i32.add"), this.#own.write("stackEnd")],
    ];
    return call(this.#sink.helper("__compact_mark", [I32], [], [I64, I32, I64, I64], body));
  }
  /** `[] -> []`: what the blocks on the stack lead to is in use. */
  #markFromStack(): Instr {
    const stackEnd = this.#own.read("stackEnd");
    const body = (): Instr[] => [
      loop([
        ...[stackEnd, this.#own.read("stack"), op("i32.eq"), LEAVE],
        ...[stackEnd, i32(WORD_SIZE), op("i32.sub"), this.#own.write("stackEnd")],
        ...[stackEnd, ...load(WORD), this.#heap.follow(), op("drop")],
      ]),
    ];
    return call(this.#sink.helper("__compact_mark_from_stack", [], [], [], body));
  }
  /** Remember the longest interval of older blocks with no references to the moving heap.
   * Check each block before tracing its children. The stack is empty on entry to each block.
   * The second walk can skip this interval since the first walk has already cleared its weak caches. */
  #markOlder(block: number): Instr[] {
    const [next, start, left, right] = [2, 3, 4, 5];
    const consider = (): Instr[] => [
      ...[get(block), get(start), op("i32.sub"), get(right), get(left), op("i32.sub"), op("i32.gt_u")],
      when([get(start), set(left), get(block), set(right)]),
    ];
    return [
      ...[i32(this.#heap.start), tee(block), tee(start), tee(left), set(right)],
      loop([
        ...[get(block), this.#heap.from(), op("i32.ge_u"), LEAVE],
        ...[i32(0), this.#own.write("sawReference")],
        ...[get(block), this.#heap.follow(), set(next)],
        this.#own.read("sawReference"),
        when([...consider(), get(next), set(start), this.#markFromStack()]),
        ...[get(next), set(block)],
      ]),
      ...consider(),
      ...[get(left), this.#own.write("gapStart"), get(right), this.#own.write("gapEnd")],
    ];
  }
  /** `[] -> []` */
  #markAll(): Instr {
    const [block, size] = [0, 1];
    const missed = this.#own.read("missed");
    const body = (): Instr[] => [
      this.#markFromStack(),
      ...this.#markOlder(block),
      loop([
        ...[missed, op("i32.eqz"), LEAVE, i32(0), this.#own.write("missed")],
        ...this.#eachMarked(block, size, [get(block), this.#heap.follow(), op("drop"), this.#markFromStack()]),
      ]),
    ];
    return call(this.#sink.helper("__compact_mark_all", [], [], [I32, I32, I32, I32, I32, I32], body));
  }
  /**
   * `[] -> []`: `each` for the marked blocks in the order of their addresses, whose size is in the local `size`. The bitmap
   * leads to them, so what is not in use is not read (#10783).
   */
  #eachMarked(block: number, size: number, each: readonly Instr[]): Instr[] {
    return [
      ...[this.#heap.from(), set(block)],
      loop([
        ...[get(block), this.#nextMarked(), tee(block), this.#own.read("bitmap"), op("i32.eq"), LEAVE],
        ...[...this.#heap.size(block), set(size), ...each],
        ...[get(block), get(size), op("i32.add"), set(block)],
      ]),
    ];
  }
  /** `[address] -> [address]`: the first marked block from this address in the heap on, or the end of the heap. */
  #nextMarked(): Instr {
    const [block, bits] = [0, 1];
    const from = this.#heap.from();
    const heapEnd = this.#own.read("bitmap");
    const body = (): Instr[] => [
      loop([
        ...[get(block), heapEnd, op("i32.ge_u"), when([heapEnd, op("return")])],
        ...[...this.#wordOf("bitmap", block), ...load(BITS), ...this.#bitOf(block), op("i64.shr_u"), tee(bits)],
        ...[i64(0n), op("i64.ne"), LEAVE],
        // To the first bit of the next word.
        ...[get(block), from, op("i32.sub"), i32((1 << BIT_WORD) - 1), op("i32.or")],
        ...[i32(1), op("i32.add"), from, op("i32.add"), set(block)],
      ]),
      ...[get(block), get(bits), op("i64.ctz"), op("i32.wrap_i64"), i32(BIT), op("i32.shl"), op("i32.add")],
    ];
    return call(this.#sink.helper("__compact_next", [I32], [I32], [I64], body));
  }
  /** `[] -> []` */
  #fillTable(): Instr {
    const [bits, word, before] = [0, 1, 2];
    const body = (): Instr[] => [
      ...[this.#own.read("bitmap"), set(bits), this.#own.read("table"), set(word)],
      loop([
        ...[get(bits), this.#own.read("table"), op("i32.eq"), LEAVE],
        ...[get(word), get(before), ...store(WORD)],
        ...[get(bits), ...load(BITS), op("i64.popcnt"), op("i32.wrap_i64"), i32(BIT), op("i32.shl")],
        ...[get(before), op("i32.add"), set(before)],
        ...[get(bits), i32(BITS_SIZE), op("i32.add"), set(bits), get(word), i32(WORD_SIZE), op("i32.add"), set(word)],
      ]),
    ];
    return call(this.#sink.helper("__compact_fill_table", [], [], [I32, I32, I32], body));
  }
  /** `[] -> []`: the new addresses are written and the marked blocks move, which ends the heap behind the last one. */
  #moveAll(): Instr {
    const [block, size, end] = [0, 1, 2];
    const body = (): Instr[] => [
      ...this.#heap.followRange(block, i32(this.#heap.start), this.#own.read("gapStart")),
      ...this.#heap.followRange(block, this.#own.read("gapEnd"), this.#heap.from()),
      ...[this.#heap.from(), set(end)],
      ...this.#eachMarked(block, size, [
        ...[get(block), this.#heap.follow(), op("drop")],
        // What lies before the first gap stays, however large it is.
        ...[get(end), get(block), op("i32.ne"), when([get(end), get(block), get(size), op("memory.copy")])],
        ...[get(end), get(size), op("i32.add"), set(end)],
      ]),
      ...this.#allocator.release([get(end)]),
    ];
    return call(this.#sink.helper("__compact_move_all", [], [], [I32, I32, I32], body));
  }
}
