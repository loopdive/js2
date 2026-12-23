// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381, ADR-0017) The linear backend's allocator: one pointer that only moves up. Nothing is freed; the memory goes
// with the instance. Every block starts with QuickJS's eight-byte header, which the caller fills in.

import type { Instr } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import { get, I32, i32, op, set, tee, trapIf, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

const PAGE_BITS = 16;
/** Memory grows by this many pages more than it must, so that growth stays rare. */
const SPARE_PAGES = 256;

/** `__alloc: [payload bytes] -> [payload address]`, aligned to eight. The memory is zero. Static data ends at `firstFree`. */
export function addBumpAllocator(sink: ModuleSink, firstFree: number): number {
  const top = sink.addGlobal({ name: "__heap_top", type: I32, mutable: true, init: [i32(firstFree)] });
  return sink.addFunction("__alloc", { kind: "func", params: [I32], results: [I32] }, [I32], body(top));
}

/** A payload must stay below 2 GiB, so that rounding its size up cannot overflow. */
function body(top: number): Instr[] {
  const [size, start] = [0, 1];
  const readTop: Instr = { op: "global.get", index: top };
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
    readTop,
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
    readTop,
    tee(start),
    get(size),
    op("i32.add"),
    { op: "global.set", index: top },
    get(start),
    i32(BLOCK_HEADER.size),
    op("i32.add"),
  ];
}
