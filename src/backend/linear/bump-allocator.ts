// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381, ADR-0017) The linear backend's allocator: one pointer that moves up. No single block is freed, only everything
// from an address on (#8513). Every block starts with QuickJS's eight-byte header, which the caller fills in.

import type { Instr } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import { get, I32, i32, op, set, tee, trapIf, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

const PAGE_BITS = 16;
/** Memory grows by this many pages more than it must, so that growth stays rare. */
const SPARE_PAGES = 256;

export class BumpAllocator {
  readonly #sink: ModuleSink;
  readonly #firstFree: number;
  #index: number | undefined;

  /** Static data ends at `firstFree`. */
  constructor(sink: ModuleSink, firstFree: number) {
    this.#sink = sink;
    this.#firstFree = firstFree;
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
    return { op: "global.set", index: this.#top() };
  }

  /** `[] -> [address]`: the header of the next block goes there. */
  get top(): Instr {
    return { op: "global.get", index: this.#top() };
  }
  /** `__alloc: [payload bytes] -> [payload address]`, aligned to eight. The memory is zero. */
  get allocate(): number {
    return this.#sink.helper("__alloc", [I32], [I32], [I32], () => body(this.top, this.#setTop));
  }
  /** `[] -> [i32]`: whether there is room for as many bytes as `size` pushes. Memory grows for it. */
  reserve(size: readonly Instr[]): Instr[] {
    const isEnough = [...free(this.top), ...size, op("i32.ge_u")];
    return [...isEnough, when([i32(1)], [...grow(size), i32(-1), op("i32.ne")], I32)];
  }
  /** `[] -> [address]`: as many bytes as `size` pushes, a multiple of eight for which there is room. */
  claim(size: Instr): Instr[] {
    return [this.top, this.top, size, op("i32.add"), this.#setTop];
  }
  /** `[] -> []`: free every block from the address `from` pushes on. */
  release(from: readonly Instr[]): Instr[] {
    return [...from, i32(0), this.top, ...from, op("i32.sub"), op("memory.fill"), ...from, this.#setTop];
  }
}

/** `[] -> [bytes]`: the free bytes, not the end address, are compared: at 4 GiB the end address would wrap to zero. */
const free = (top: Instr): Instr[] => [op("memory.size"), i32(PAGE_BITS), op("i32.shl"), top, op("i32.sub")];
/** `[] -> [pages before, or -1]`. */
const grow = (size: readonly Instr[]): Instr[] => [
  ...size,
  i32(PAGE_BITS),
  op("i32.shr_u"),
  i32(SPARE_PAGES),
  op("i32.add"),
  op("memory.grow"),
];

/** A payload must stay below 2 GiB, so that rounding its size up cannot overflow. */
function body(top: Instr, setTop: Instr): Instr[] {
  const [size, start] = [0, 1];
  return [
    get(size),
    i32(BLOCK_HEADER.size + 7),
    op("i32.add"),
    i32(-8),
    op("i32.and"),
    set(size),
    ...free(top),
    get(size),
    op("i32.lt_u"),
    when([...grow([get(size)]), i32(-1), op("i32.eq"), trapIf()]),
    top,
    tee(start),
    get(size),
    op("i32.add"),
    setTop,
    get(start),
    i32(BLOCK_HEADER.size),
    op("i32.add"),
  ];
}
