// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { BumpAllocator } from "../src/backend/linear/bump-allocator.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { Instr } from "../src/wasm/model/instructions.js";

interface Heap {
  readonly memory: WebAssembly.Memory;
  alloc(bytes: number): number;
}

function instantiate(firstFree: number, maxPages?: number): Heap {
  const module = createEmptyModule();
  const { allocate } = new BumpAllocator(
    {
      helper(name, params, results, locals, body) {
        const typeIdx = module.types.push({ kind: "func", params, results }) - 1;
        const declared = locals.map((local, index) => ({ name: `l${index}`, type: local }));
        return module.functions.push({ name, typeIdx, locals: declared, body: body(), exported: false }) - 1;
      },
      addGlobal: (global) => module.globals.push(global) - 1,
      variable(name, value) {
        const known = module.globals.findIndex((global) => global.name === name);
        const init: Instr[] = [{ op: "i32.const", value }];
        return known < 0 ? this.addGlobal({ name, type: { kind: "i32" }, mutable: true, init }) : known;
      },
      hasVariable: (name) => module.globals.some((global) => global.name === name),
    },
    firstFree,
  );
  module.memories = [{ min: 1, ...(maxPages === undefined ? {} : { max: maxPages }) }];
  module.exports.push(
    { name: "alloc", desc: { kind: "func", index: allocate } },
    { name: "memory", desc: { kind: "memory", index: 0 } },
  );
  const instance = new WebAssembly.Instance(new WebAssembly.Module(emitBinary(module) as BufferSource));
  return instance.exports as unknown as Heap;
}

describe("#8381 linear bump allocator", () => {
  it("hands out aligned blocks one behind the other, each with room for its header", () => {
    const heap = instantiate(16);
    expect([heap.alloc(1), heap.alloc(8), heap.alloc(0), heap.alloc(9), heap.alloc(1)]).toEqual([24, 40, 56, 64, 88]);
  });

  it("grows the memory when a block does not fit, and the new memory is zero", () => {
    const heap = instantiate(65_536 - 16);
    expect(heap.alloc(8)).toBe(65_528);
    expect(heap.memory.buffer.byteLength).toBe(65_536);
    const large = heap.alloc(200_000);
    expect(large).toBe(65_544);
    expect(heap.memory.buffer.byteLength).toBeGreaterThanOrEqual(large + 200_000);
    expect(new Uint8Array(heap.memory.buffer, large, 200_000).every((byte) => byte === 0)).toBe(true);
  });

  it("grows a large memory by a part of its size, so that the system can use large pages (#10797)", () => {
    const heap = instantiate(16);
    heap.alloc(64 << 20);
    const before = heap.memory.buffer.byteLength;
    while (heap.memory.buffer.byteLength === before) heap.alloc(1 << 16);
    expect(heap.memory.buffer.byteLength - before).toBeGreaterThan(before / 32);
    expect(heap.memory.buffer.byteLength % (2 << 20)).toBe(0);
  });

  it("traps when the memory cannot grow, and keeps its state", () => {
    const heap = instantiate(16, 1);
    expect(() => heap.alloc(70_000)).toThrow(WebAssembly.RuntimeError);
    expect(heap.alloc(8)).toBe(24);
  });
});
