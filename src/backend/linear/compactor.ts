// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10191) Moves what is in use together without room for copies of it, for the collector (`collector.ts`).
//
// It visits the references to objects that may move twice. The first time marks the objects in use: a bitmap
// has a bit for each eight bytes of the heap, and those of an object in use are set. Then the place of each object is
// known: the bytes in use before it. So the second time writes the new addresses, and moves each object down in the order
// of the addresses, over what is not in use any more.
//
// The bitmap and a stack lie behind the heap. Beside each word of the bitmap are the bytes in use before it: both are
// asked for together, and mostly come from the main memory. They take a 32nd of the size of the heap. The stack has the
// objects that are marked and whose references are not. Where it has no room, all marked objects are read once more.
//
// Nearly all the time of a collector goes to waiting for memory. So two queues stand between a reference and the object
// that it leads to: in the first it waits for its bit, in the second the object waits until it has come from memory.

import type { Instr } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import { call, get, I32, i32, I64, i64, LEAVE, loop, op, set, tee, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { OwnGlobals } from "./own-globals.js";
import { type FieldLayout, load, store } from "./record-layout.js";

const WORD = { storage: "i32", offset: 0 } as const;
const BITS = { storage: "i64", offset: 0 } as const;
const BEFORE = { storage: "i32", offset: 8 } as const;
/** Many blocks reach into a second line of the cache. Behind the last block are the tables. */
const NEXT_LINE = { storage: "i32", offset: 64 } as const;
/** `2 ** n` bytes of the heap have a bit, and a word of the bitmap. */
const BIT = 3;
const BIT_WORD = 9;
/** An entry, a word of the bitmap and what is in use before it, has `2 ** n` bytes. */
const LOG_ENTRY = 4;
const ENTRY_SIZE = 1 << LOG_ENTRY;
const WORD_SIZE = 4;
/** The stack grows by so many bytes. */
const STACK_STEP = 1 << 16;
/** So long is each queue, in bytes. */
const QUEUE_SIZE = 16 * WORD_SIZE;

/** `[address] -> []`: what is there comes into the cache. Native programs do not wait for it (`function-to-llvm.ts`). */
const ask = (at: FieldLayout): Instr[] => [...load(at), op("drop")];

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

type Variable =
  | "phase"
  | "bitmap"
  | "asked"
  | "nextAsked"
  | "fetched"
  | "stack"
  | "stackEnd"
  | "missed"
  | "sawReference"
  | "gapStart"
  | "gapEnd";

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
    const bytes = 0;
    // Without any stack, each pass over all marked objects could mark only one more.
    const needed = [get(bytes), i32(2 * QUEUE_SIZE + STACK_STEP), op("i32.add")];
    const body = (): Instr[] => [
      ...[top, this.#heap.from(), op("i32.sub"), i32((1 << BIT_WORD) - 1), op("i32.add")],
      ...[i32(BIT_WORD), op("i32.shr_u")],
      ...[i32(LOG_ENTRY), op("i32.shl"), set(bytes)],
      ...[...this.#allocator.reserve(needed), op("i32.eqz"), when([i32(0), op("return")])],
      ...[...this.#allocator.claim(get(bytes)), this.#own.write("bitmap")],
      ...[...this.#allocator.claim(i32(QUEUE_SIZE)), this.#own.write("asked")],
      ...[...this.#allocator.claim(i32(QUEUE_SIZE)), this.#own.write("fetched")],
      ...[top, this.#own.write("stack"), top, this.#own.write("stackEnd")],
      ...[i32(MARKING), this.#own.write("phase"), i32(1)],
    ];
    return call(this.#sink.helper("__compact", [], [I32], [I32], body));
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

  /** `[] -> [address]`: the entry for the block. */
  #entryOf(block: number): Instr[] {
    const index = [get(block), this.#heap.from(), op("i32.sub"), i32(BIT_WORD), op("i32.shr_u")];
    return [this.#own.read("bitmap"), ...index, i32(LOG_ENTRY), op("i32.shl"), op("i32.add")];
  }
  /** `[] -> [i64]`: which bit of its word is the block's first. */
  #bitOf(block: number): Instr[] {
    const bit = [get(block), this.#heap.from(), op("i32.sub"), i32(BIT), op("i32.shr_u")];
    return [...bit, op("i64.extend_i32_u"), i64(63n), op("i64.and")];
  }
  /** `[block] -> [address]`: where the block is in the end. */
  #place(): Instr {
    const [block, entry] = [0, 1];
    const before = [i64(1n), ...this.#bitOf(block), op("i64.shl"), i64(1n), op("i64.sub")];
    const body = (): Instr[] => [
      ...[this.#heap.from(), ...this.#entryOf(block), tee(entry), ...load(BEFORE), op("i32.add")],
      ...[get(entry), ...load(BITS), ...before, op("i64.and"), op("i64.popcnt")],
      ...[op("i32.wrap_i64"), i32(BIT), op("i32.shl"), op("i32.add")],
    ];
    return call(this.#sink.helper("__compact_place", [I32], [I32], [I32], body));
  }

  /** `[block] -> []`: the block is in use. It waits for its entry, and the one that has waited longest is marked. */
  #mark(): Instr {
    const [block, slot, oldest] = [0, 1, 2];
    const next = this.#own.read("nextAsked");
    const body = (): Instr[] => [
      ...[...this.#entryOf(block), ...ask(WORD)],
      ...[this.#own.read("asked"), next, op("i32.add"), tee(slot), ...load(WORD), set(oldest)],
      ...[get(slot), get(block), ...store(WORD)],
      ...[next, i32(WORD_SIZE), op("i32.add"), i32(QUEUE_SIZE - 1), op("i32.and"), this.#own.write("nextAsked")],
      ...[get(oldest), when([get(oldest), this.#markNow()])],
    ];
    return call(this.#sink.helper("__compact_mark", [I32], [], [I32, I32], body));
  }
  /** `[] -> []`: no block waits for its entry any more. */
  #markAsked(): Instr {
    const [slot, block] = [0, 1];
    const body = (): Instr[] => [
      ...[this.#own.read("asked"), set(slot)],
      loop([
        ...[get(slot), ...load(WORD), tee(block)],
        when([get(slot), i32(0), ...store(WORD), get(block), this.#markNow()]),
        ...[get(slot), i32(WORD_SIZE), op("i32.add"), tee(slot), this.#own.read("fetched"), op("i32.eq"), LEAVE],
      ]),
    ];
    return call(this.#sink.helper("__compact_mark_asked", [], [], [I32, I32], body));
  }
  /** `[block] -> []`: only its first bit tells that a block is in use until it has its turn, which is when it is read. */
  #markNow(): Instr {
    const { top } = this.#allocator;
    const [block, word, bit, bits] = [0, 1, 2, 3];
    const stackEnd = this.#own.read("stackEnd");
    const body = (): Instr[] => [
      ...[...this.#entryOf(block), tee(word), ...load(BITS), tee(bits)],
      ...[i64(1n), ...this.#bitOf(block), op("i64.shl"), tee(bit), op("i64.and"), op("i64.eqz"), op("i32.eqz")],
      ...[when([op("return")]), get(word), get(bits), get(bit), op("i64.or"), ...store(BITS)],
      ...[stackEnd, top, op("i32.eq")],
      when([
        ...[...this.#allocator.reserve([i32(STACK_STEP)]), op("i32.eqz")],
        when([i32(1), this.#own.write("missed"), op("return")]),
        ...[...this.#allocator.claim(i32(STACK_STEP)), op("drop")],
      ]),
      ...[stackEnd, get(block), ...store(WORD), stackEnd, i32(WORD_SIZE), op("i32.add"), this.#own.write("stackEnd")],
    ];
    return call(this.#sink.helper("__compact_mark_now", [I32], [], [I32, I64, I64], body));
  }
  /** `[block] -> []`: all bits of a marked block are set, and what it refers to is in use. */
  #scan(): Instr {
    const [block, bits, word, first, count] = [0, 1, 2, 3, 4];
    const body = (): Instr[] => [
      ...[...this.#heap.size(block), i32(BIT), op("i32.shr_u"), op("i64.extend_i32_u"), set(bits)],
      ...[...this.#entryOf(block), set(word), ...this.#bitOf(block), set(first)],
      loop([
        // As many bits as the block still has and the word has room for.
        ...[get(bits), i64(64n), get(first), op("i64.sub"), tee(count)],
        ...[get(bits), get(count), op("i64.lt_u"), op("select"), set(count)],
        ...[get(word), get(word), ...load(BITS), i64(-1n), i64(64n), get(count), op("i64.sub"), op("i64.shr_u")],
        ...[get(first), op("i64.shl"), op("i64.or"), ...store(BITS)],
        ...[get(bits), get(count), op("i64.sub"), tee(bits), op("i64.eqz"), LEAVE],
        ...[get(word), i32(ENTRY_SIZE), op("i32.add"), set(word), i64(0n), set(first)],
      ]),
      ...[get(block), this.#heap.follow(), op("drop")],
    ];
    return call(this.#sink.helper("__compact_scan", [I32], [], [I64, I32, I64, I64], body));
  }
  /**
   * `[] -> []`: what the blocks that are marked, or are about to be, lead to is in use. A block waits from the time when its
   * memory is asked for until the others in front of it are done.
   */
  #markFromStack(): Instr {
    const stackEnd = this.#own.read("stackEnd");
    const [block, first, last] = [0, 1, 2];
    const inQueue = (at: number): Instr[] => [
      ...[this.#own.read("fetched"), get(at), i32(QUEUE_SIZE - 1), op("i32.and"), op("i32.add")],
    ];
    const next = (at: number): Instr[] => [get(at), i32(WORD_SIZE), op("i32.add"), set(at)];
    const body = (): Instr[] => [
      loop([
        loop([
          ...[get(last), get(first), op("i32.sub"), i32(QUEUE_SIZE), op("i32.eq"), LEAVE],
          ...[stackEnd, this.#own.read("stack"), op("i32.eq"), LEAVE],
          ...[stackEnd, i32(WORD_SIZE), op("i32.sub"), this.#own.write("stackEnd")],
          ...[stackEnd, ...load(WORD), tee(block), ...ask(WORD), get(block), ...ask(NEXT_LINE)],
          ...[...inQueue(last), get(block), ...store(WORD), ...next(last)],
        ]),
        ...[get(first), get(last), op("i32.eq")],
        when(
          [this.#markAsked(), stackEnd, this.#own.read("stack"), op("i32.eq")],
          [...inQueue(first), ...load(WORD), ...next(first), this.#scan(), i32(0)],
          I32,
        ),
        LEAVE,
      ]),
    ];
    return call(this.#sink.helper("__compact_mark_from_stack", [], [], [I32, I32, I32], body));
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
        ...this.#eachMarked(block, size, [get(block), this.#scan(), this.#markFromStack()]),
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
        ...[...this.#entryOf(block), ...load(BITS), ...this.#bitOf(block), op("i64.shr_u"), tee(bits)],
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
    const [entry, before] = [0, 1];
    const body = (): Instr[] => [
      ...[this.#own.read("bitmap"), set(entry)],
      loop([
        ...[get(entry), this.#own.read("asked"), op("i32.eq"), LEAVE],
        ...[get(entry), get(before), ...store(BEFORE)],
        ...[get(entry), ...load(BITS), op("i64.popcnt"), op("i32.wrap_i64"), i32(BIT), op("i32.shl")],
        ...[get(before), op("i32.add"), set(before)],
        ...[get(entry), i32(ENTRY_SIZE), op("i32.add"), set(entry)],
      ]),
    ];
    return call(this.#sink.helper("__compact_fill_table", [], [], [I32, I32], body));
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
