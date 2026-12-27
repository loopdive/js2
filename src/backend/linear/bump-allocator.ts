// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381, ADR-0017) The linear backend's allocator: one pointer that moves up. No single block is freed, only everything
// from an address on (#8513). Every block starts with QuickJS's eight-byte header, which the caller fills in.

import type { Instr } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import { get, I32, i32, op, readGlobal, set, trapIf, when, writeGlobal } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

const PAGE_BITS = 16;
/** Memory grows by this many pages more than it must, so that growth stays rare. */
const SPARE_PAGES = 16;

export class BumpAllocator {
  readonly #sink: ModuleSink;
  readonly #firstFree: number;
  #index: number | undefined;
  #beforeRelease: ((from: readonly Instr[]) => Instr[]) | undefined;

  /** Static data ends at `firstFree`. */
  constructor(sink: ModuleSink, firstFree: number) {
    this.#sink = sink;
    this.#firstFree = firstFree;
  }

  /** `code` runs before the memory from the address `from` pushes on goes. */
  whenReleasing(code: (from: readonly Instr[]) => Instr[]): void {
    this.#beforeRelease = code;
  }
  /** Whether the program allocates at all; one that does not gets no allocator. */
  get used(): boolean {
    return this.#index !== undefined;
  }
  /** The global that holds the pointer, where `used`. */
  get pointer(): number | undefined {
    return this.#index;
  }
  #top(): number {
    const init = [i32(this.#firstFree)];
    return (this.#index ??= this.#sink.addGlobal({ name: "__heap_top", type: I32, mutable: true, init }));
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
      ...[...free(this.top), get(size), op("i32.lt_u")],
      when([...grow(this.top, [get(size)]), i32(-1), op("i32.eq"), trapIf()]),
      ...[...this.claim(get(size)), i32(BLOCK_HEADER.size), op("i32.add")],
    ]);
  }
  /** `[] -> [i32]`: whether there is room for as many bytes as `size` pushes. Memory grows for it. */
  reserve(size: readonly Instr[]): Instr[] {
    const isEnough = [...free(this.top), ...size, op("i32.ge_u")];
    return [...isEnough, when([i32(1)], [...grow(this.top, size), i32(-1), op("i32.ne")], I32)];
  }
  /** `[] -> [address]`: as many bytes as `size` pushes, a multiple of eight for which there is room. */
  claim(size: Instr): Instr[] {
    return [this.top, this.top, size, op("i32.add"), this.#setTop];
  }
  /** `[] -> []`: free every block from the address `from` pushes on. */
  release(from: readonly Instr[]): Instr[] {
    const freed = [...from, i32(0), this.top, ...from, op("i32.sub"), op("memory.fill"), ...from, this.#setTop];
    return [...(this.#beforeRelease?.(from) ?? []), ...freed];
  }
  /** `[] -> []`: the same where there are any. */
  releaseAny(from: Instr): Instr[] {
    return [this.top, from, op("i32.ne"), when(this.release([from]))];
  }
}

/** `[] -> [bytes]`: the free bytes, not the end address, are compared: at 4 GiB the end address would wrap to zero. */
const free = (top: Instr): Instr[] => [op("memory.size"), i32(PAGE_BITS), op("i32.shl"), top, op("i32.sub")];
/** `[] -> [pages before, or -1]`: makes room for more bytes than are free. */
const grow = (top: Instr, size: readonly Instr[]): Instr[] => [
  ...[...size, ...free(top), op("i32.sub"), i32(PAGE_BITS), op("i32.shr_u")],
  ...[i32(SPARE_PAGES), op("i32.add"), op("memory.grow")],
];
