// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { LOOKUP_ONLY_ORDINAL } from "../src/backend/wasmgc/program/compact-record-shapes.js";
import * as emitter from "../src/emit/binary.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { i32Const, ifEmpty, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  nativeStringLiteralHash,
} from "../src/shared/contracts/ordinary-record-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

// 576 distinct terminal rows in a 512-entry table. Computed keys would exercise
// the dynamic fallback instead of putting any pressure on the transition cache.
const width = 24;
function literalCases(variable: string, operation: (property: string) => string) {
  return Array.from(
    { length: width },
    (_, i) => `if (${variable} === ${i}) { ${operation("r." + variable + i)} }`,
  ).join("\n");
}

const source = `
  "use strict";
  var out = "";
  function note(v) { out += "|" + v; }
  function read(o) { return o.amount; }
  note(read(new String("probe")));
  function Row(n) { this.label = "new"; this.amount = n; this.done = false; }
  function makeRow(n) { return new Row(n); }
  function expose(o) {
    // Unlike Object.keys, this makes a property table of a compact record.
    var names = Object.getOwnPropertyNames(o);
    note(names.length);
    for (var k = 0; k < names.length; k++) note(names[k]);
  }
  var a = makeRow(1), b = makeRow(2), reversed = makeRow(3), alias = a;
  a.x = 4; a.y = 5; b.x = 6; b.y = 7; reversed.y = 8; reversed.x = 9;
  alias.x = 10;
  note(b.x); note(a.x); note(reversed.x); note(read(a)); note(read(b));
  expose(a); expose(b); expose(reversed);
  alias.y = 20; note(b.y); note(a.y);

  var left = makeRow(11), right = makeRow(12);
  left["1fuolpc"] = 31; right["0egfk4u"] = 32;
  // Same child key and parent hash, different parents.
  left.child = 33; right.child = 34;
  expose(left); expose(right);
  note(left["1fuolpc"]); note(right["0egfk4u"]); note(left.child); note(right.child);

  function put(o, part, v) { o[part + "il"] = v; }
  var dynamic = makeRow(15), fresh = makeRow(16);
  dynamic.tail = 40; put(dynamic, "ta", 53); note(dynamic.tail); expose(dynamic);
  put(fresh, "sa", 54); note(fresh.sail); expose(fresh);

  // a.x and b.x warmed this exact transition. A later inherited setter must
  // still run on the original receiver, before any own x can be published.
  var later = makeRow(17);
  Object.defineProperty(Row.prototype, "x", { configurable: true, set: function(n) {
    note(this === later); note(n); expose(this);
    delete Row.prototype.x;
    this.x = n + 1;
    throw 82;
  }});
  try { later.x = 70; } catch (e) { note(e); }
  note(later.x); expose(later);

  // The inherited read-only property sits behind another key with the
  // same full hash. Neither the negative read nor the warmed append may skip it.
  Row.prototype["0egfk4u"] = 83;
  Object.defineProperty(Row.prototype, "1fuolpc", { configurable: true, value: 84 });
  var blocked = makeRow(19);
  note(blocked["1fuolpc"]);
  try { blocked["1fuolpc"] = 85; } catch (e) { note(e instanceof TypeError); }
  note(blocked["1fuolpc"]); expose(blocked);
  delete Row.prototype["1fuolpc"]; delete Row.prototype["0egfk4u"];

  // Reenter the same grouped constructor after invalidating a warmed key.
  Object.defineProperty(Row.prototype, "amount", { configurable: true, set: function(n) {
    note(this.label); note(this.done); expose(this);
    delete Row.prototype.amount;
    var inner = makeRow(n + 1);
    note(inner.amount); note(inner.done);
    throw 81;
  }});
  try { makeRow(18); } catch (e) { note(e); }

  function pressure() {
    var count = 0;
    for (var i = 0; i < ${width}; i++) for (var j = 0; j < ${width}; j++) {
      var r = makeRow(i);
      ${literalCases("i", (p) => `${p} = i;`)}
      ${literalCases("j", (p) => `${p} = j + 100;`)}
      ${literalCases("i", (p) => `if (${p} !== i) throw 91;`)}
      ${literalCases("j", (p) => `if (${p} !== j + 100) throw 92;`)}
      if (r.amount !== i || r.done !== false) throw 93;
      count++;
    }
    return count;
  }
  note(pressure());
`;

// Duplicate a pooled literal's initializer after the pool is fixed. The same
// spelling and hash now come from a fresh struct that is not a trusted literal.
function addLiteralProbe(mod: WasmModule) {
  const pool = mod.globals.find(({ name }) => name === "recordLiterals");
  const key = pool?.init.find((op) => op.op === "global.get");
  const empty = mod.globals.findIndex(({ name }) => name === "emptyRecordShape");
  const transition = mod.functions.findIndex(({ name }) => name === "__record_transition");
  if (!key || empty < 0 || transition < 0) throw new Error("Missing record transition inputs");
  const clone = mod.globals.push({ ...mod.globals[key.index]!, name: "clonedLiteral" }) - 1;
  for (const [name, index] of Object.entries({ empty, literal: key.index, clone })) {
    mod.exports.push({ name, desc: { kind: "global", index } });
  }
  mod.exports.push({ name: "transition", desc: { kind: "func", index: transition } });
}

function checkLiteralIdentity(wasm: WebAssembly.Module) {
  // Keep the cache empty for this probe and leave the pressure run untouched.
  const { exports } = new WebAssembly.Instance(wasm);
  const global = (name: string) => (exports[name] as WebAssembly.Global).value;
  const transition = exports.transition as (parent: unknown, key: unknown, index: number) => unknown;
  const parent = global("empty"),
    literal = global("literal"),
    clone = global("clone");
  // Vitest cannot inspect the fields of opaque WasmGC references.
  expect(clone === literal).toBe(false);
  expect(transition(parent, literal, LOOKUP_ONLY_ORDINAL) === null).toBe(true);
  const row = transition(parent, literal, 0);
  expect(transition(parent, literal, LOOKUP_ONLY_ORDINAL) === row).toBe(true);
  expect(transition(parent, clone, LOOKUP_ONLY_ORDINAL) === null).toBe(true);
  expect(row !== null).toBe(true);
  expect(transition(parent, literal, 0) === row).toBe(true);
  expect(transition(parent, clone, 0) === null).toBe(true);
}

// Snapshot the actual row references on entry to the first materializations,
// before the dictionary takes ownership. Only instrument a copy of the real module.
function checkSharing(mod: WasmModule) {
  const types = indexPhysicalTypes(mod.types).entries;
  const record = types.find(({ definition }) => definition.name === "$CompactRecord");
  const shape = types.find(({ definition }) => definition.name === "$RecordShape");
  const materialize = mod.functions.find(({ name }) => name === "__materialize_record");
  const group = mod.functions.find(({ name }) => name?.endsWith("source-objects:" + DISTINCT_RECORD_INITIALIZER));
  const pressure = mod.functions.find(({ name }) => name === "pressure");
  if (!record || !shape || !materialize || !group || !pressure) throw new Error("Missing record coverage");
  const layout = shape.definition.kind === "sub" ? shape.definition.type : shape.definition;
  if (layout.kind !== "struct") throw new Error("Missing record shape fields");
  expect(layout.fields.every((field) => !field.mutable)).toBe(true);

  group.body.unshift(...counter(mod, "grouped"));
  const count = mod.globals.length;
  materialize.body.unshift(...counter(mod, "expanded"));
  // Each literal append must complete before exposure. Both dynamic writes
  // must leave compact storage before adding any key, including the new "sail".
  const lengths = [5, 5, 5, 5, 5, 4, 3];
  const probe: Instr[] = [];
  for (const [i, length] of lengths.entries()) {
    const index = mod.globals.length,
      name = "row" + i;
    const typeIdx = shape.typeIndex;
    mod.globals.push({ name, type: { kind: "ref_null", typeIdx }, mutable: true, init: [{ op: "ref.null", typeIdx }] });
    mod.exports.push({ name, desc: { kind: "global", index } });
    probe.push(
      { op: "global.get", index: count },
      i32Const(i),
      { op: "i32.eq" },
      ifEmpty([
        localGet(0),
        { op: "struct.get", typeIdx: record.typeIndex, fieldIdx: OBJECT_FIELD.count },
        i32Const(length),
        { op: "i32.ne" },
        ifEmpty([{ op: "unreachable" }]),
        localGet(0),
        { op: "struct.get", typeIdx: record.typeIndex, fieldIdx: Object.keys(OBJECT_FIELD).length },
        { op: "global.set", index },
      ]),
    );
  }
  materialize.body.unshift(...probe);
  // Offset the counter to avoid overwriting the captured rows during pressure.
  pressure.body.unshift(i32Const(lengths.length), { op: "global.set", index: count });
  addLiteralProbe(mod);
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  checkLiteralIdentity(wasm);
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  // Include both warmed append probes, the throwing constructor and its reentrant call.
  expect((exports.grouped as WebAssembly.Global).value).toBe(lengths.length + 4 + width * width);
  const rows = lengths.map((_, i) => (exports["row" + i] as WebAssembly.Global).value);
  expect(rows).not.toContain(null);
  expect(rows[0]).toBe(rows[1]);
  expect(new Set(rows).size).toBe(lengths.length - 1);
  const expanded = (exports.expanded as WebAssembly.Global).value - lengths.length;
  expect(expanded).toBeGreaterThanOrEqual(width * width - 512);
  expect(expanded).toBeLessThan(width * width);
}

it("shares ordered literal keys without conflating values, colliding spellings or exhausted transitions", async () => {
  expect(nativeStringLiteralHash("1fuolpc")).toBe(nativeStringLiteralHash("0egfk4u"));
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const expected = freshRealmOut(source);
    const result = await compileAfterRpc(
      `${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`,
      runnerOptions(),
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const wasm = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    const instance = new WebAssembly.Instance(wasm);
    (instance.exports.__module_init as () => void)();
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing Wasm emission");
    checkSharing(structuredClone(captured));
  } finally {
    emission.mockRestore();
  }
}, 180_000);
