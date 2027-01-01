// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { watFunction } from "./helpers/wat-functions.js";
import { finalizeInternalGcProgram, internalGcCarriers } from "../src/backend/wasmgc/program/internal-gc-carriers.js";
import { projectClosedEqref } from "../src/backend/wasmgc/program/closed-eqref.js";
import { readIdentityComparison } from "../src/backend/wasmgc/program/receiver-paths.js";
import { emitWat } from "../src/emit/wat.js";
import { forgetCode } from "../src/wasm/physical/code-columns.js";
import { unpackModule } from "../src/wasm/physical/packed-code.js";
import type { ValType } from "../src/ir/types.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { buildBooleanBoxInitializer, buildBoxBooleanBody } from "../src/runtime/wasmgc/values/boolean-bodies.js";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { declines, emitGc, type NeutralModule, neutralModule, onColumns } from "./helpers/neutral-programs.js";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { inGcForm } from "./helpers/gc-module.js";

const ext: ValType = { kind: "externref" },
  any: ValType = { kind: "anyref" },
  eq: ValType = { kind: "eqref" },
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
  expect(emitWat(inGcForm(projected))).toContain("(ref.null eq)");
  expect(projected.functions[0]!.body).toHaveLength(base.functions[0]!.body.length - 2);
  expect(base.globals[0]!.type).toEqual(ext);
});
it("folds a private Boolean box consumed directly by ToBoolean without changing escaping values", () => {
  const m = neutralModule();
  m.types.push(
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [i32], results: [ext] },
    { kind: "func", params: [ext], results: [i32] },
    { kind: "struct", fields: [{ name: "value", type: i32, mutable: false }] },
  );
  for (const value of [0, 1] as const)
    m.globals.push({
      name: "boolean" + value,
      type: { kind: "ref", typeIdx: 3 },
      mutable: false,
      init: buildBooleanBoxInitializer(3, value),
    });
  const input = { op: "local.get", index: 0 } as const;
  const box = { op: "call", funcIdx: 1 } as const;
  const check = { op: "call", funcIdx: 2 } as const;
  const both = [input, box, check];
  m.functions.push(
    { name: "roundTrip", typeIdx: 0, exported: false, locals: [], body: both },
    {
      name: "internedBox",
      typeIdx: 1,
      exported: false,
      locals: [],
      body: buildBoxBooleanBody({ mode: "interned", trueGlobalIndex: 1, falseGlobalIndex: 0 }),
    },
    {
      name: "truth",
      typeIdx: 2,
      exported: false,
      locals: [],
      body: [input, { op: "value.to_object" }, { op: "object.as", type: 3 }, { op: "record.get", type: 3, field: 0 }],
    },
    {
      name: "retained",
      typeIdx: 0,
      exported: false,
      locals: [{ name: "saved", type: ext }],
      body: [input, box, { op: "local.tee", index: 1 }, check],
    },
    { name: "otherBox", typeIdx: 1, exported: false, locals: [], body: [input, box] },
    {
      name: "otherProducer",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [input, { op: "call", funcIdx: 4 }, check],
    },
  );
  for (const index of [0, 3, 5]) {
    const name = m.functions[index]!.name;
    m.exports.push({ name, desc: { kind: "func", index } });
  }
  m.invocationContext = { globals: [0, 0, 0], adapters: [], booleanDemand: { box: 1, check: 2 } };
  const projected = internalGcCarriers(m);
  expect(projected.functions[0]!.body).toEqual([input, { op: "i32.eqz" }, { op: "i32.eqz" }]);
  for (const index of [3, 5]) expect(projected.functions[index]!.body).toEqual(m.functions[index]!.body);
  expect(m.functions[0]!.body).toEqual(both);
  for (const candidate of [m, projected]) {
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(candidate)));
    for (const name of ["roundTrip", "retained", "otherProducer"])
      for (const v of [0, 1, -1, 2, -2147483648])
        expect((exports[name] as (v: number) => number)(v)).toBe(v === 0 ? 0 : 1);
  }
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
  const final = unpackModule<typeof m>(finalizeInternalGcProgram(m, false));
  expect(final.types[1]).toEqual({ kind: "func", params: [eq], results: [] });
  expect(read(final)).toBe(27);
});
it("projects an exported global with the others", () => {
  const m = example();
  m.exports.push({ name: "view", desc: { kind: "global", index: 0 } });
  expect(m.globals[0]!.type).toEqual(ext);
  const projected = internalGcCarriers(m);
  expect(projected.globals[0]!.type).toEqual(any);
  expect(onColumns(projectClosedEqref, projected).globals[0]!.type).toEqual(eq);
});
it("preserves reference-bearing tables, tags, functions and import interfaces", () => {
  for (const kind of ["tag", "table"] as const) {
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

it("narrows internal storage, shared joins and casts while preserving null and traps", () => {
  const m = example();
  m.types[0] = { kind: "func", params: [i32], results: [i32] };
  m.globals[0] = { ...m.globals[0]!, type: any, init: [{ op: "object.null", type: -18 }] };
  const shared: NeutralInstr[] = [
    { op: "global.get", index: 0 },
    { op: "object.is", type: -19 },
  ];
  m.functions[0]!.body = [
    { op: "local.get", index: 0 },
    {
      op: "if",
      blockType: { kind: "val", type: any },
      then: [{ op: "i32.const", value: 3 }, { op: "integer.box" }],
      else: [{ op: "object.null", type: -18 }],
    },
    { op: "object.as", type: -19, nullable: true },
    { op: "global.set", index: 0 },
    { op: "local.get", index: 0 },
    { op: "if", blockType: { kind: "val", type: i32 }, then: shared, else: shared },
  ];
  m.types.push({ kind: "func", params: [], results: [i32] });
  m.functions.push({
    name: "cast",
    exported: true,
    typeIdx: 1,
    locals: [{ name: "local", type: any }],
    body: [
      { op: "global.get", index: 0 },
      { op: "object.as", type: -19 },
      { op: "local.set", index: 0 },
      { op: "local.get", index: 0 },
      { op: "object.as", type: -20 },
      { op: "integer.unbox" },
    ],
  });
  m.exports.push({ name: "cast", desc: { kind: "func", index: 1 } });

  const projected = onColumns(projectClosedEqref, m);
  expect(projected.globals[0]!.type).toEqual(eq);
  expect(projected.functions[1]!.locals[0]!.type).toEqual(eq);
  const oldJoin = m.functions[0]!.body.at(-1),
    newJoin = projected.functions[0]!.body.at(-1);
  if (oldJoin?.op !== "if" || newJoin?.op !== "if") throw new Error("Missing shared join");
  expect(oldJoin.then).toBe(shared);
  expect(newJoin.then).toBe(newJoin.else);
  expect(newJoin.then.map(({ op }) => op)).toEqual(["global.get", "object.is_null", "i32.eqz"]);
  expect(projected.functions[1]!.body[1]!.op).toBe("object.non_null");
  for (const candidate of [m, projected]) {
    const { read, cast } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(candidate))).exports;
    expect((read as (value: number) => number)(0)).toBe(0);
    expect(() => (cast as () => number)()).toThrow(WebAssembly.RuntimeError);
    expect((read as (value: number) => number)(1)).toBe(1);
    expect((cast as () => number)()).toBe(3);
  }
});

it("retains potentially observable type collisions and closed-world boundary exceptions", () => {
  const m = internalGcCarriers(example());
  m.types.push({ kind: "func", params: [eq], results: [] }, { kind: "func", params: [any], results: [] });
  m.functions.push({ name: "indirect", typeIdx: 1, exported: false, body: [], locals: [] });
  expect(declines(projectClosedEqref, m)).toBe(false);
  m.tables.push({ elementType: "funcref", min: 1 });
  m.elements.push({ tableIdx: 0, offset: [{ op: "i32.const", value: 0 }], funcIndices: [1] });
  expect(declines(projectClosedEqref, m)).toBe(true);
  m.tables.length = m.elements.length = 0;
  m.exports.push({ name: "accept", desc: { kind: "func", index: 1 } });
  expect(declines(projectClosedEqref, m)).toBe(true);
  m.exports.pop();
  m.functions[0]!.body.unshift({ op: "value.null" }, { op: "value.to_object" }, { op: "drop" });
  forgetCode();
  expect(declines(projectClosedEqref, m)).toBe(true);
});

it("accepts null but rejects foreign anyrefs before comparing an object witness", () => {
  const m = neutralModule();
  m.types.push(
    { kind: "func", params: [], results: [any] },
    { kind: "func", params: [any, any], results: [i32] },
    { kind: "struct", fields: [] },
    { kind: "func", params: [any], results: [i32] },
  );
  m.functions.push(
    { name: "make", typeIdx: 0, exported: true, locals: [], body: [{ op: "record.new", type: 2 }] },
    readIdentityComparison(1, { kind: "guarded", object: 2, strictEq: 2 }),
    { name: "fallback", typeIdx: 1, exported: false, locals: [], body: [{ op: "i32.const", value: 17 }] },
    readIdentityComparison(1, { kind: "proven" }),
    {
      name: "nullable",
      typeIdx: 3,
      exported: true,
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "object.is", type: COMPARABLE_OBJECT, nullable: true },
      ],
    },
  );
  for (const [index, name] of ["make", "guarded", "", "proven", "nullable"].entries()) {
    if (name) m.exports.push({ name, desc: { kind: "func", index } });
  }
  expect(declines(projectClosedEqref, m)).toBe(true);
  expect(emitWat(inGcForm(m))).toContain("ref.test (ref null eq)");
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(m)));
  const make = exports.make as () => unknown;
  const object = make();
  const nullable = exports.nullable as (x: unknown) => number;
  expect(nullable(null)).toBe(1);
  expect(nullable({})).toBe(0);
  for (const name of ["guarded", "proven"]) {
    const compare = exports[name] as (a: unknown, b: unknown) => number;
    expect(compare(object, object)).toBe(1);
    for (const other of [null, undefined, {}, [], make(), true, 1, 1.25, NaN, "x", Symbol()])
      expect(compare(other, object)).toBe(0);
  }
  const guarded = exports.guarded as (a: unknown, b: unknown) => number;
  expect(guarded(null, null)).toBe(17);
  expect(guarded(1, 1)).toBe(17);
});

it("projects nullable identity to ref.eq for both guarded and proven object witnesses", () => {
  const m = neutralModule();
  m.types.push(
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [any, any], results: [i32] },
    { kind: "struct", fields: [{ name: "value", type: i32, mutable: false }] },
  );
  m.globals.push({
    name: "object",
    type: { kind: "ref", typeIdx: 2 },
    mutable: false,
    init: [
      { op: "i32.const", value: 0 },
      { op: "record.new", type: 2 },
    ],
  });
  const selected: NeutralInstr = {
    op: "if",
    blockType: { kind: "val", type: any },
    then: [{ op: "global.get", index: 0 }],
    else: [{ op: "object.null", type: COMPARABLE_OBJECT }],
  };
  m.functions.push(
    {
      name: "read",
      typeIdx: 0,
      exported: true,
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "i32.const", value: 1 },
        { op: "i32.and" },
        selected,
        { op: "local.get", index: 0 },
        { op: "i32.const", value: 2 },
        { op: "i32.and" },
        selected,
        { op: "call", funcIdx: 1 },
      ],
    },
    readIdentityComparison(1, { kind: "guarded", object: 2, strictEq: 2 }),
    { name: "fallback", typeIdx: 1, exported: false, body: [{ op: "i32.const", value: 17 }], locals: [] },
    readIdentityComparison(1, { kind: "proven" }),
  );
  m.exports.push({ name: "read", desc: { kind: "func", index: 0 } });
  const projected = onColumns(projectClosedEqref, m);
  const guard = projected.functions[1]!.body[2];
  expect(guard?.op === "if" && guard.then.map(({ op }) => op)).toEqual(["local.get", "local.get", "object.same"]);
  expect(projected.functions[3]!.body.map(({ op }) => op)).toEqual(["local.get", "local.get", "object.same"]);
  for (const candidate of [m, projected]) {
    const { read } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(candidate))).exports;
    const run = read as (x: number) => number;
    expect([0, 1, 2, 3].map(run)).toEqual([17, 17, 0, 1]);
  }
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

it("uses native String equality for an immutable literal without coercing the left operand", async () => {
  await yieldToRpc();
  const result = await compile(
    `
      function literal(value) { return value === "target"; }
      function empty(value) { return value === ""; }
      function astral(value) { return value === "😀"; }
      function surrogate(value) { return value === "\ud800"; }
      function longLiteral(value) { return value === "abcdefghijklmnopqrstuvwxyz0123456789"; }
      var needle = "target";
      function dynamic(value) { return value === needle; }
      function joined(a, b) { return a + b; }
      var object = { valueOf: function() { throw 17; }, toString: function() { throw 18; } };
      // Keep the three comparator bodies observable even when direct calls inline.
      var compare = [literal, empty, dynamic];
      if (!compare[0](joined("tar", "get")) || !literal(String.fromCharCode(116,97,114,103,101,116)))
        throw 1;
      if (literal(undefined) || literal(null) || literal(0) || literal(false) || literal(object) ||
          literal(new String("target")) || literal("targét"))
        throw 2;
      if (!compare[2]("target")) throw 3;
      needle = "other";
      if (dynamic("target") || !dynamic("other")) throw 4;
      if (!compare[1]("") || empty("z") || empty(0) || empty(null) || empty(new String(""))) throw 5;
      if (!astral(String.fromCharCode(0xd83d, 0xde00)) || astral("ab") || astral("😀a")) throw 6;
      if (!surrogate(String.fromCharCode(0xd800)) || surrogate("a") || surrogate("😀")) throw 7;
      if (!longLiteral(joined("abcdefghijklmnop", "qrstuvwxyz0123456789")) ||
          longLiteral(joined("abcdefghijklmnop", "qrstuvwxyz0123456780")) ||
          longLiteral(joined("abcdefghijklmnop", "qrstuvwxyz012345678"))) throw 8;
    `,
    { ...runnerOptions(), emitWat: true },
    undefined,
    "refuse",
  );
  expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  const functions = result.wat!.split(/^ {2}\(func /m).slice(1);
  const own = functions.findIndex((body) => body.startsWith("$__strict_eq_string_literal "));
  const empty = functions.findIndex((body) => body.startsWith("$__strict_eq_empty_string "));
  const strict = functions.findIndex((body) => body.startsWith("$__js_strict_eq "));
  const strings = functions.findIndex((body) => body.startsWith("$__str_equals "));
  for (const [name, index] of Object.entries({ own, empty, strict, strings }))
    expect(index, name).toBeGreaterThanOrEqual(0);
  const call = (index: number) => new RegExp(`call ${index}\\s*$`, "m");
  for (const [name, target] of Object.entries({ literal: own, empty, dynamic: strict })) {
    const body = watFunction(result.wat!, name + "__value");
    for (const candidate of [own, empty, strict]) expect(call(candidate).test(body), name).toBe(candidate === target);
  }
  expect(call(strings).test(functions[own]!)).toBe(true);
  expect(functions[own]!).toMatch(/struct\.get[\s\S]*i32\.eq[\s\S]*\(if/);
  expect(functions[own]!.match(/ref\.test/g)).toHaveLength(1);
  expect(functions[empty]!).toContain("i32.eqz");
  expect(functions[empty]!).not.toContain("call ");
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.binary));
  expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
});
