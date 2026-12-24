// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { internalGcCarriers } from "../src/backend/wasmgc/program/internal-gc-carriers.js";
import { emitWat } from "../src/emit/wat.js";
import { gcProgram } from "../src/wasm/physical/neutral-to-gc.js";
import type { ValType } from "../src/ir/types.js";

import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { emitGc, type NeutralModule, neutralModule } from "./helpers/neutral-programs.js";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const ext: ValType = { kind: "externref" },
  any: ValType = { kind: "anyref" },
  i32: ValType = { kind: "i32" };
function example() {
  const m = neutralModule();
  m.types.push({ kind: "func", params: [], results: [i32] });
  m.globals.push({ name: "value", type: ext, mutable: true, init: [{ op: "value.null" }] });
  m.functions.push({
    name: "read",
    typeIdx: 0,
    exported: true,
    locals: [],
    body: [
      { op: "i32.const", value: -42 },
      { op: "integer.box" },
      { op: "value.from_object" },
      { op: "global.set", index: 0 },
      { op: "global.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: -20 },
      { op: "integer.unbox" },
    ],
  });
  m.exports.push({ name: "read", desc: { kind: "func", index: 0 } });
  return m;
}
function read(m: NeutralModule) {
  const { read } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(m))).exports;
  return (read as () => number)();
}
it("keeps a native reference across global storage, removing both conversions while preserving the original model", () => {
  const base = example(),
    projected = internalGcCarriers(base);
  expect(read(base)).toBe(-42);
  expect(read(projected)).toBe(-42);
  expect(projected.globals[0]!.type).toEqual(any);
  expect(emitWat(gcProgram(projected))).toContain("(ref.null eq)");
  expect(projected.functions[0]!.body).toHaveLength(base.functions[0]!.body.length - 2);
  expect(base.globals[0]!.type).toEqual(ext);
});
it("keeps an internal thrown value on the GC heap through its matching catch", () => {
  const m = example();
  m.types.push({ kind: "func", params: [ext], results: [] });
  m.tags.push({ name: "exception", typeIdx: 1 });
  m.functions[0]!.body = [
    {
      op: "block",
      blockType: { kind: "val", type: ext },
      body: [
        {
          op: "try_table",
          blockType: { kind: "empty" },
          catches: [{ kind: "catch", tagIdx: 0, depth: 0 }],
          body: [
            { op: "i32.const", value: 27 },
            { op: "integer.box" },
            { op: "value.from_object" },
            { op: "throw", tagIdx: 0 },
          ],
        },
        { op: "unreachable" },
      ],
    },
    { op: "value.to_object" },
    { op: "object.as", type: -20 },
    { op: "integer.unbox" },
  ];
  expect(read(m)).toBe(27);
  const projected = internalGcCarriers(m);
  expect(projected.types[1]).toEqual({ kind: "func", params: [any], results: [] });
  expect(read(projected)).toBe(27);
});
it("preserves reference-bearing exports, tables, tags and import interfaces", () => {
  for (const kind of ["global", "tag", "table"] as const) {
    const m = example();
    if (kind === "tag") {
      m.types.push({ kind: "func", params: [ext], results: [] });
      m.tags.push({ name: "x", typeIdx: 1 });
    }
    if (kind === "table") m.tables.push({ elementType: "funcref", min: 1 });
    m.exports.push({ name: "boundary", desc: { kind, index: 0 } });
    expect(internalGcCarriers(m)).toBe(m);
  }
  const m = example();
  m.types.push({ kind: "func", params: [{ kind: "funcref" }], results: [] });
  m.functions.push({ name: "accept", typeIdx: 1, exported: true, body: [], locals: [] });
  m.exports.push({ name: "accept", desc: { kind: "func", index: 1 } });
  expect(internalGcCarriers(m)).toBe(m);
  m.exports.pop();
  m.imports.push({ name: "unknown", module: "env", desc: { kind: "func", typeIdx: 1 } });
  expect(internalGcCarriers(m)).toBe(m);
});
it("retains runtime distinctions between structurally similar heap types", () => {
  const m = example();
  m.types.push(
    { kind: "array", name: "a", element: ext, mutable: true },
    { kind: "array", name: "b", element: any, mutable: true },
  );
  m.functions[0]!.body = [
    { op: "i32.const", value: 0 },
    { op: "sequence.new_default", type: 1 },
    { op: "value.from_object" },
    { op: "value.to_object" },
    { op: "object.is", type: 2 },
  ];
  expect(read(m)).toBe(0);
  expect(internalGcCarriers(m)).toBe(m);
});
it("merges direct-only signatures, retaining the original when an affected target is address-taken", () => {
  const m = example();
  m.types.push({ kind: "func", params: [ext], results: [] }, { kind: "func", params: [any], results: [] });
  m.functions.push({ name: "f", typeIdx: 1, exported: false, body: [], locals: [] });
  expect(internalGcCarriers(m)).not.toBe(m);
  m.tables.push({ elementType: "funcref", min: 1 });
  m.elements.push({ tableIdx: 0, offset: [{ op: "i32.const", value: 0 }], funcIndices: [1] });
  expect(internalGcCarriers(m)).toBe(m);
});
it("keeps the canonical function type seen by other Wasm modules for a public scalar function in a recursive group", () => {
  const m = example();
  m.types = [{ kind: "rec", types: [m.types[0]!, { kind: "array", name: "private", element: ext, mutable: true }] }];
  expect(internalGcCarriers(m)).toBe(m);
});

it("keeps explicitly indexed abstract value types outside the canonical group proof", () => {
  const m = example();
  m.types.push({ kind: "func", params: [{ kind: "ref_null", typeIdx: -18 }], results: [] });
  expect(internalGcCarriers(m)).toBe(m);
});

it("emits and runs a closed numeric-ABI Prepared script with native GC storage", async () => {
  await yieldToRpc();
  const result = await compile(
    "var o = { x: 7 }; if (o.x !== 7) throw 99;",
    { ...runnerOptions(), emitWat: true },
    undefined,
    "refuse",
  );
  expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  // #8871: the last pass types each JavaScript value `eqref`, which every value of a closed module fits.
  expect(result.wat).toContain("eqref");
  expect(result.wat).not.toContain("anyref");
  expect(result.wat).not.toMatch(/(?:extern\.convert_any|any\.convert_extern)/);
  const compiled = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  const instance = new WebAssembly.Instance(compiled);
  expect(instance.exports.__module_init).toBeTypeOf("function");
  expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
});
