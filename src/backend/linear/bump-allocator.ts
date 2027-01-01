// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381, ADR-0017) The linear backend's allocator: one pointer that moves up. No single block is freed, only everything
// from an address on (#8513). Every block starts with QuickJS's eight-byte header, which the caller fills in.

import type { Instr } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import { call, get, I32, i32, op, readGlobal, set, tee, trapIf, when, writeGlobal } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

const TOP = "__heap_top";
const PAGE_BITS = 16;
/** Memory grows by this many pages more than it must, so that growth stays rare. */
const SPARE_PAGES = 16;
const MOST_PAGES = 1 << 16;
/**
 * And by one of so many parts of its size, or of what it can still grow by where that is less. Then it ends where a large
 * page of the system does: a native program has these only where memory grew by all of one (`system/posix-c.ts`).
 */
const SPARE_PART = 32;
const LARGE_PAGE = 32;

export class BumpAllocator {
  readonly #sink: ModuleSink;
  readonly #firstFree: number;
  readonly #room: number | undefined;

  /** Static data ends at `firstFree`. Memory grows for the blocks, unless they have a fixed `room` behind that. */
  constructor(sink: ModuleSink, firstFree: number, room?: number) {
    this.#sink = sink;
    this.#firstFree = firstFree;
    this.#room = room;
  }

  /** Whether the program allocates at all; one that does not gets no allocator. */
  get used(): boolean {
    return this.#sink.hasVariable(TOP);
  }
  /** Where the memory has to end at least when the program starts. */
  get firstEnd(): number {
    return this.#firstFree + (this.#room ?? 0);
  }
  /** The global that holds the pointer, where `used`. */
  get pointer(): number | undefined {
    return this.used ? this.#top() : undefined;
  }
  #top(): number {
    return this.#sink.variable(TOP, this.#firstFree);
  }
  get #setTop(): Instr {
    return writeGlobal(this.#top());
  }

  /** `[] -> [address]`: the header of the next block goes there. */
  get top(): Instr {
    return readGlobal(this.#top());
  }
  /**
   * `__alloc: [payload bytes] -> [payload address]`, aligned to eight. The memory is zero. A payload must stay below
   * 2 GiB, so that rounding its size up cannot overflow.
   */
  get allocate(): number {
    const size = 0;
    return this.#sink.helper("__alloc", [I32], [I32], [], () => [
      ...[get(size), i32(BLOCK_HEADER.size + 7), op("i32.add"), i32(-8), op("i32.and"), set(size)],
      ...this.#need(get(size)),
      ...[...this.claim(get(size)), i32(BLOCK_HEADER.size), op("i32.add")],
    ]);
  }
  /** `[] -> []`: traps where there is no room for as many bytes as `size` pushes. */
  #need(size: Instr): Instr[] {
    if (this.#room !== undefined) return [...this.fits([size]), op("i32.eqz"), trapIf()];
    return [...[...free(this.top), size, op("i32.lt_u")], when([size, this.#grow, i32(-1), op("i32.eq"), trapIf()])];
  }
  /** `[] -> [i32]`: whether the bytes already fit, without trying to grow memory. */
  fits(size: readonly Instr[]): Instr[] {
    const room = this.#room === undefined ? free(this.top) : [i32(this.firstEnd), this.top, op("i32.sub")];
    return [...room, ...size, op("i32.ge_u")];
  }
  /** `[] -> [i32]`: whether there is room for as many bytes as `size` pushes. Memory grows for it where it can. */
  reserve(size: readonly Instr[]): Instr[] {
    const isEnough = this.fits(size);
    if (this.#room !== undefined) return isEnough;
    return [...isEnough, when([i32(1)], [...size, this.#grow, i32(-1), op("i32.ne")], I32)];
  }
  /** `[bytes] -> [pages before, or -1]`: makes room for more bytes than are free. */
  get #grow(): Instr {
    const [size, spare, more] = [0, 1, 2];
    const pages = op("memory.size");
    const body = (): Instr[] => [
      ...[i32(MOST_PAGES), pages, op("i32.sub"), tee(spare), pages, get(spare), pages, op("i32.lt_u"), op("select")],
      ...[i32(SPARE_PART), op("i32.div_u"), set(spare)],
      ...[get(size), ...free(this.top), op("i32.sub"), i32(PAGE_BITS), op("i32.shr_u")],
      ...[i32(SPARE_PAGES), op("i32.add"), get(spare), op("i32.add"), tee(more)],
      ...[i32(0), pages, get(more), op("i32.add"), op("i32.sub"), i32(LARGE_PAGE - 1), op("i32.and")],
      ...[i32(0), get(spare), i32(LARGE_PAGE), op("i32.ge_u"), op("select"), op("i32.add"), op("memory.grow")],
    ];
    return call(this.#sink.helper("__grow", [I32], [I32], [I32, I32], body));
  }
  /** `[] -> [address]`: as many bytes as `size` pushes, a multiple of eight for which there is room. */
  claim(size: Instr): Instr[] {
    return [this.top, this.top, size, op("i32.add"), this.#setTop];
  }
  /** `[] -> []`: free every block from the address `from` pushes on. */
  release(from: readonly Instr[]): Instr[] {
    return [...from, i32(0), this.top, ...from, op("i32.sub"), op("memory.fill"), ...from, this.#setTop];
  }
  /** `[] -> []`: the same where there are any. */
  releaseAny(from: Instr): Instr[] {
    return [this.top, from, op("i32.ne"), when(this.release([from]))];
  }
}

/** `[] -> [bytes]`: the free bytes, not the end address, are compared: at 4 GiB the end address would wrap to zero. */
const free = (top: Instr): Instr[] => [op("memory.size"), i32(PAGE_BITS), op("i32.shl"), top, op("i32.sub")];
