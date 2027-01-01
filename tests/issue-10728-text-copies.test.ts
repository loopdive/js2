// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10728) A command copies a text to and from the memory it shares with its host as one block: the bodies on their own,
// for each length and place, and the calls of the library with every kind of text and place.
import { expect, it, vi } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { defineFunction } from "../src/runtime/platform/host-functions.js";
import { textCopies } from "../src/wasi/platform/text-copies.js";
import { i32Const, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { JS_STRING } from "../src/shared/contracts/quickjs-layout.js";
import type { Instr, ValType } from "../src/wasm/model/instructions.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

vi.setConfig({ testTimeout: 120_000 });

/** No program can name the calls, so the library makes them, and the program prints what they answered. */
const PROBE = `
  const long = "abcdefghijklmnopqrstuvwxyz\\u00e9\\u20ac";
  let rope = "";
  for (let i = 0; i < 40; i++) rope += String.fromCharCode(65 + (i % 26)) + "xy";
  const lines = [];
  const copy = (name, text, from, count) => {
    const taken = storeText(BYTES, text, from, count);
    lines.push(name + " " + taken + " " + escape(loadText(BYTES, taken)));
  };
  copy("whole", "GET", 0, 3);
  copy("slice", long.slice(5, 25), 2, 9);
  copy("end of a slice", long.slice(5, 25), 15, 100);
  copy("rope", rope, 3, 13);
  copy("wide", long, 24, 9);
  copy("before the text", long.slice(5, 15), -1, 11);
  copy("behind the text", long, 99, 5);
  copy("fractions", long, 1.7, 3.9);
  copy("no number", long, NaN, 3);
  copy("less than nothing", long, 0, -3);
  storeText(BYTES, "0123456789", 0, 10);
  const text = __js2b_new_text(6);
  lines.push("part " + __js2b_load_text(text, 2, BYTES, 100) + " " + escape(text));
  globalThis.probed = lines.join("\\n");
`;
vi.mock("../src/wasi/stdlib/generated/system-library.js", async (original) => {
  const library = await original<typeof import("../src/wasi/stdlib/generated/system-library.js")>();
  return { ...library, MEMORY: library.MEMORY + PROBE };
});

const I32 = { kind: "i32" } as const;
/** Where a text with linear units has them. */
const UNITS_AT = 20_000;
const FROM = 3;
const TO = 101;

/** Exports `load(address, count)`, which fills the units from `FROM` on, and `store(count)`, which hands them to `TO`. */
function copiesOf(units: "linear" | "GC") {
  const module = createEmptyModule();
  module.types.push({ kind: "array", name: "units", element: { kind: "i16" }, mutable: true });
  module.memories.push({ min: 1 });
  const array: ValType = { kind: "ref_null", typeIdx: 0 };
  const bodies = textCopies(units === "GC" ? { typeIdx: 0 } : "linear");
  const signature = { params: [units === "GC" ? array : I32, I32, I32, I32], results: [] };
  const [load, store] = (["load_text", "store_text"] as const).map((name) =>
    defineFunction(module, name, signature, bodies[name]),
  );
  module.globals.push({ name: "text", type: array, mutable: true, init: [{ op: "ref.null", typeIdx: 0 }] });
  const text: Instr[] = units === "GC" ? [{ op: "global.get", index: 0 }] : [i32Const(UNITS_AT - JS_STRING.size)];
  const exported = (name: string, params: ValType[], body: Instr[]) => {
    const index = defineFunction(module, `test:${name}`, { params, results: [] }, { locals: [], body });
    module.exports.push({ name, desc: { kind: "func", index } });
  };
  exported("make", [I32], [localGet(0), { op: "array.new_default", typeIdx: 0 }, { op: "global.set", index: 0 }]);
  exported("load", [I32, I32], [...text, i32Const(FROM), localGet(0), localGet(1), { op: "call", funcIdx: load! }]);
  exported("store", [I32], [...text, i32Const(FROM), i32Const(TO), localGet(0), { op: "call", funcIdx: store! }]);
  module.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitBinary(module) as BufferSource));
  return exports as Record<"make" | "load" | "store", CallableFunction> & { memory: WebAssembly.Memory };
}

it.each(["linear", "GC"] as const)("copies each length to its place and nothing beside it, %s units", (units) => {
  const { make, load, store, memory } = copiesOf(units);
  const bytes = new Uint8Array(memory.buffer);
  for (const size of [0, 1, 2, 3, 4, 5, 7, 8, 9, 255, 4097]) {
    const input = Uint8Array.from({ length: size }, (_, index) => (index * 37 + 129) & 255);
    bytes.fill(99);
    // The last byte is the memory's last one.
    bytes.set(input, bytes.length - size);
    make(size + FROM);
    load(bytes.length - size, size);
    if (units === "linear") {
      const words = new Uint16Array(memory.buffer, UNITS_AT, size + FROM + 1);
      expect([...words.subarray(FROM, FROM + size)]).toEqual([...input]);
      expect([words[FROM - 1], words[FROM + size]]).toEqual([0x6363, 0x6363]);
    }
    store(size);
    expect(bytes.slice(TO, TO + size)).toEqual(input);
    expect([bytes[TO - 1], bytes[TO + size]]).toEqual([99, 99]);
  }
});

it("stores the low byte of a unit that is no byte", () => {
  const { store, memory } = copiesOf("linear");
  new Uint16Array(memory.buffer, UNITS_AT + 2 * FROM).set([0x1234, 0xffff, 0x8000, 0x0141, 0x20ac]);
  store(5);
  expect([...new Uint8Array(memory.buffer, TO, 5)]).toEqual([0x34, 0xff, 0x00, 0x41, 0xac]);
});

it.each([
  ["WasmGC", { target: "wasi" }],
  ["linear memory", { target: "linear", environment: "wasi" }],
] as const)("copies parts of every kind of text and stays inside of it: %s", async (_name, compile) => {
  const source = `import { writeSync } from "node:fs"; writeSync(1, (globalThis as any).probed);`;
  expect((await runWasiCommand(source, { compile })).out.split("\n")).toEqual([
    "whole 3 GET",
    "slice 9 hijklmnop",
    "end of a slice 5 uvwxy",
    "rope 13 BxyCxyDxyExyF",
    "wide 4 yz%E9%AC",
    "before the text 10 fghijklmno",
    "behind the text 0 ",
    "fractions 3 bcd",
    "no number 0 ",
    "less than nothing 0 ",
    "part 4 %00%000123",
  ]);
});
