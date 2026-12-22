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

export interface BumpAllocator {
  /** `__alloc: [payload bytes] -> [payload address]`, aligned to eight. The memory is zero. */
  readonly allocate: number;
  /** `[] -> [address]`: the header of the next block goes there. */
  readonly top: Instr;
  /** `[] -> []`: free every block from the address `from` pushes on. */
  release(from: Instr): Instr[];
}

/** Static data ends at `firstFree`. */
export function addBumpAllocator(sink: ModuleSink, firstFree: number): BumpAllocator {
  const index = sink.addGlobal({ name: "__heap_top", type: I32, mutable: true, init: [i32(firstFree)] });
  const top: Instr = { op: "global.get", index };
  const setTop: Instr = { op: "global.set", index };
  return {
    allocate: sink.helper("__alloc", [I32], [I32], [I32], () => body(top, setTop)),
    top,
    release: (from) => [from, i32(0), top, from, op("i32.sub"), op("memory.fill"), from, setTop],
  };
}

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
    // The free bytes, not the end address, are compared: at 4 GiB the end address would wrap to zero.
    op("memory.size"),
    i32(PAGE_BITS),
    op("i32.shl"),
    top,
    op("i32.sub"),
    get(size),
    op("i32.lt_u"),
    when([
      get(size),
      i32(PAGE_BITS),
      op("i32.shr_u"),
      i32(SPARE_PAGES),
      op("i32.add"),
      op("memory.grow"),
      i32(-1),
      op("i32.eq"),
      trapIf(),
    ]),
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
