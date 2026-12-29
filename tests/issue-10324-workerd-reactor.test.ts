// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileC } from "../src/compiler/c-program.js";
import { withReactor } from "../src/compiler/joined-reactor.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { defineFunction } from "../src/runtime/platform/host-functions.js";
import { sharedMemoryCopies } from "../src/runtime/platform/wasi/system-calls.js";
import { i32Const, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { systemContract } from "../src/shared/contracts/system-calls.js";

function command() {
  const module = createEmptyModule();
  module.types.push({ kind: "struct", name: "object", fields: [] });
  module.memories.push({ min: 2 });
  const number = { kind: "f64" } as const;
  const index = defineFunction(
    module,
    "test:" + systemContract("reactor"),
    { params: [number, number, number], results: [number] },
    { locals: [], body: [{ op: "unreachable" }] },
  );
  module.exports.push(
    { name: "call", desc: { kind: "func", index } },
    { name: "memory", desc: { kind: "memory", index: 0 } },
  );
  return module;
}

function library(text: string) {
  return compileC({ name: "counter.c", text }, { exports: ["reactor"] });
}

it("calls a C library directly and shares data only within the instance", () => {
  const binary = library(`
    static int counter = 9;
    static int add(volatile int *p) { return (*p)++; }
    int reactor(int delta, unsigned char *p, int length) {
      int copy = delta;
      if (length != 1) return -1;
      p[0] += add(&copy);
      return ++counter + copy;
    }`);
  const linked = withReactor(command(), { binary });
  const module = new WebAssembly.Module(emitBinary(linked) as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  expect(WebAssembly.Module.exports(module).map(({ name }) => name)).toEqual(["call", "memory"]);
  const make = () => {
    const { call, memory } = new WebAssembly.Instance(module).exports;
    return { run: call as CallableFunction, bytes: new Uint8Array((memory as WebAssembly.Memory).buffer) };
  };
  const a = make(),
    b = make();
  a.bytes[5001] = 45;
  expect(a.run(2, 5001, 1)).toBe(13);
  expect(a.bytes[5001]).toBe(47);
  expect(a.run(2, 5001, 1)).toBe(14);
  expect(b.bytes[5001]).toBe(0);
  expect(b.run(2, 5001, 1)).toBe(13);
  expect(b.run(2, 5001, 0)).toBe(-1);
});

it("refuses an incompatible C export or memory already occupied by the program", () => {
  expect(() => withReactor(command(), { binary: library("int reactor(int *n){return *n;}") })).toThrow(
    /incompatible export/,
  );
  const own = command();
  own.dataSegments.push({ offset: 80000, bytes: new Uint8Array([1]) });
  const binary = library("int reactor(int op, int *at, int n) {return *at;}");
  expect(() => withReactor(own, { binary })).toThrow(/WASI buffers/);
});

it.each([false, true])("copies unaligned GC byte ranges right up to memory's edge (SIMD %s)", (simd) => {
  const module = createEmptyModule();
  module.types.push({ kind: "array", name: "bytes", element: { kind: "i8" }, mutable: true });
  module.memories.push({ min: 1 });
  const i32 = { kind: "i32" } as const;
  const array = { kind: "ref", typeIdx: 0 } as const;
  const signature = { params: [array, i32, i32, i32], results: [] };
  const { load_bytes, store_bytes } = sharedMemoryCopies(array, simd);
  const load = defineFunction(module, "load", signature, load_bytes);
  const store = defineFunction(module, "store", signature, store_bytes);
  const index = defineFunction(
    module,
    "copy",
    { params: [i32, i32], results: [] },
    {
      locals: [{ name: "buffer", type: { kind: "ref_null", typeIdx: 0 } }],
      body: [
        localGet(1),
        i32Const(3),
        { op: "i32.add" },
        { op: "array.new_default", typeIdx: 0 },
        { op: "local.tee", index: 2 },
        { op: "ref.as_non_null" },
        i32Const(3),
        localGet(0),
        localGet(1),
        { op: "call", funcIdx: load },
        localGet(2),
        { op: "ref.as_non_null" },
        i32Const(3),
        i32Const(101),
        localGet(1),
        { op: "call", funcIdx: store },
      ],
    },
  );
  module.exports.push(
    { name: "copy", desc: { kind: "func", index } },
    { name: "memory", desc: { kind: "memory", index: 0 } },
  );
  const { copy, memory } = new WebAssembly.Instance(new WebAssembly.Module(emitBinary(module) as BufferSource)).exports;
  const data = new Uint8Array((memory as WebAssembly.Memory).buffer);
  for (const size of [0, 1, 7, 8, 9, 15, 16, 17, 31, 32, 33, 255, 4097]) {
    const input = Uint8Array.from({ length: size }, (_, i) => (i * 37 + 129) & 255);
    data.fill(99);
    data.set(input, data.length - size);
    (copy as CallableFunction)(data.length - size, size);
    expect(data.slice(101, 101 + size)).toEqual(input);
    expect([data[100], data[101 + size]]).toEqual([99, 99]);
  }
});
