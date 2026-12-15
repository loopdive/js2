// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const script = `
  "use strict";
  var out = "", calls = 0;
  function note(value) { out += "|" + value; }
  function test(value) { return value.test; }
  note(test(1)); note(test("a")); note(test(new String("a"))); note(test(true));

  // Activate the existing receiver pass independently of the global below.
  function C() {}
  ${Array.from({ length: 132 }, (_, i) => `C.prototype.f${i} = ${i};`).join("\n")}
  C.prototype.show = function() {
    note(this.f0); note(this.f1); note(this.f2); note(this.f3);
    note(this.f4); note(this.f5); note(this.f6); note(this.f7);
  };
  new C().show();

  // No individual function has eight sites. Their common owner does.
  var state = {score: 10, a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8};
  function score() { return state.score; }
  function left() { note(state.a); note(state.b); note(state.c); note(state.d); }
  function right() { note(state.e); note(state.f); note(state.g); note(state.h); }
  left(); right(); left(); right();
  for (var i = 0; i < 32; i++) note(score());
  // A second binding shares the key but must invalidate only its own slice.
  var other = state, alternate = {score: 42, a: 43};
  function pair() { note(state.score === other.score); note(other.score); note(score()); }
  function more() {
    note(other.score); note(other.score); note(other.score);
    note(other.score); note(other.score); note(other.score);
  }
  more(); pair(); other = alternate; pair(); more();
  var old = state;
  old.score = 11; note(score());
  for (var j = 0; j < 80; j++) old["extra" + j] = j;
  old.score = 12; note(score());
  delete old.score; note(score()); old.score = 13; note(score()); note(score());

  var parent = {};
  Object.defineProperty(parent, "score", {configurable: true, get: function() {
    calls++; return this.a;
  }});
  state = Object.create(parent);
  state.a = 14; note(score()); note(score()); left();
  Object.defineProperty(state, "score", {configurable: true, writable: true, value: 15});
  note(score()); note(score()); delete state.score; note(score());
  var replacement = {score: 16, a: 17};
  state = old; note(score()); note(score()); left(); pair();
  Object.defineProperty(old, "score", {configurable: true, get: function() {
    calls++; note(this === old); state = replacement;
    note(score()); note(score()); return 18;
  }});
  note(score()); note(score()); left();
  Object.defineProperty(state, "score", {configurable: true, get: function() { calls++; throw 19; }});
  try { note(score()); } catch (e) { note("caught" + e); }
  Object.defineProperty(state, "score", {value: 20});
  note(score()); note(score()); note(calls);

  function Tiny(n) { this.label = "fresh"; this.score = n; this.done = false; }
  function createTiny(n) { return new Tiny(n); }
  function enumerate(o) { note(Object.keys(o).length); }
  state = createTiny(21);
  note(score()); note(score()); state.score = 22; note(score());
  enumerate(state);
`;

function counter(mod: WasmModule, name: string): Instr[] {
  const index = mod.globals.length;
  mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name, desc: { kind: "global", index } });
  return [{ op: "global.get", index }, { op: "i32.const", value: 1 }, { op: "i32.add" }, { op: "global.set", index }];
}

function observe(mod: WasmModule) {
  const bind = mod.functions.findIndex((fn) => fn.name === "__bind_module_field");
  const generic = mod.functions.findIndex((fn) => fn.name === "__get_with_property_read_base");
  expect(mod.globals.find((g) => g.name === "moduleFields")?.mutable).toBe(false);
  expect(bind).toBeGreaterThanOrEqual(0);
  expect(generic).toBeGreaterThanOrEqual(0);
  const calls = (op: Instr, target: number) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === target;
  const hit = counter(mod, "fieldHits");
  for (const fn of mod.functions) {
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "if" && op.else && op.then.some((item) => calls(item, bind))) op.else.unshift(...hit);
    });
  }
  const body = mod.functions[bind]!.body;
  const fallback = body.findIndex((op) => calls(op, generic));
  expect(fallback).toBeGreaterThanOrEqual(0);
  body.splice(fallback, 0, ...counter(mod, "fieldMisses"));
  // This is the only compact allocation. Its table must stay lazy until enumeration.
  const bodyOf = (name: string) => {
    const fn = mod.functions.find((item) => item.name === name);
    if (!fn) throw new Error("Missing " + name);
    return fn.body;
  };
  const enumeration = counter(mod, "enumerations");
  bodyOf("__create_compact_record").unshift(...counter(mod, "created"));
  bodyOf("enumerate").unshift(...enumeration);
  bodyOf("__materialize_record").unshift(
    ...counter(mod, "materialized"),
    enumeration[0]!,
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: counter(mod, "premature") },
  );
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  const exports = new WebAssembly.Instance(wasm).exports;
  (exports.__module_init as () => void)();
  expect((exports.fieldHits as WebAssembly.Global).value).toBeGreaterThanOrEqual(31);
  expect((exports.fieldMisses as WebAssembly.Global).value).toBeGreaterThan(0);
  expect((exports.created as WebAssembly.Global).value).toBe(1);
  expect((exports.enumerations as WebAssembly.Global).value).toBe(1);
  expect((exports.premature as WebAssembly.Global).value).toBe(0);
  expect((exports.materialized as WebAssembly.Global).value).toBe(1);
}

it("reuses live module fields through growth and resumes ordinary reads after replacement and reentry", async () => {
  const expected = runInNewContext(script + "\nout;");
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const source = script + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;";
    const result = await compileAfterRpc(source, runnerOptions());
    expect(result.errors.map((e) => e.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod);
    expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
    const captured = emission.mock.calls.at(-1)?.[0];
    if (!captured) throw new Error("Missing Wasm emission");
    observe(structuredClone(captured));
  } finally {
    emission.mockRestore();
  }
}, 90_000);
