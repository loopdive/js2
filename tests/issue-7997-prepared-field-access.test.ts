// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  ${ORDINARY_INSTANCES}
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
  old.score = null; note(score()); note(score());
  old.score = undefined; note(score()); note(score());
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

  // Bind the same object through two roots. A dynamic write must retire
  // both projections. Neither getters nor reentry may replay the lookup.
  var token = {}, next = {}, catalog = {item: token, a: 17}, linked = catalog;
  function first(v) { return v === catalog.item; }
  function second(v) { return v === linked.item; }
  function readBoth(v) { note(first(v)); note(second(v)); }
  function replace(o,k,v) { o[k]=v; }
  function exercise() {
    note(catalog.a); note(catalog.b); note(catalog.c); note(catalog.d);
    note(catalog.e); note(catalog.f); note(catalog.g); note(catalog.item === token);
    note(linked.a); note(linked.b); note(linked.c); note(linked.d);
    note(linked.e); note(linked.f); note(linked.g); note(linked.item === token);
  }
  exercise(); readBoth(token); readBoth(next);
  replace(linked,"item",next); readBoth(token); readBoth(next);
  linked.item = 42; readBoth(42); readBoth(next);
  function number() { return catalog.a; }
  function primitives() {
    var count=0;
    for (var i=0;i<32;++i) if(first(42)&&second(42)&&number()===17) count++;
    note(count);
  }
  catalog = {item: token}; linked = catalog; readBoth(token); readBoth(next);
  delete linked.item; readBoth(token); readBoth(undefined);
  linked.item = token; readBoth(token); readBoth(next);
  Object.defineProperty(catalog,"item",{configurable:true,get:function() {
    calls++; catalog = {item: next}; note(first(next)); return token;
  }});
  note(first(token)); note(first(next)); note(calls);
  linked = catalog; readBoth(next); readBoth(token);
  Object.defineProperty(linked,"item",{get:function(){calls++; throw 31;}});
  try { note(second(next)); } catch(error) { note(error); }
  note(calls);

  function Tiny(n) { this.label = "fresh"; this.score = n; this.done = false; }
  function createTiny(n) { return new Tiny(n); }
  // Unlike Object.keys, this makes a property table of a compact record.
  function enumerate(o) { note(Object.getOwnPropertyNames(o).length); }
  state = createTiny(21);
  note(score()); note(score()); state.score = 22; note(score());
  enumerate(state);
  catalog = {item: token, a:17}; linked=catalog; readBoth(token); note(number());
  linked.item=42; primitives();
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
  const storage = mod.globals.find((g) => g.name === "moduleFields");
  expect(storage?.mutable).toBe(false);
  if (storage?.type.kind !== "ref") throw new Error("Missing module field storage");
  const typeIdx = storage.type.typeIdx;
  const layout = indexPhysicalTypes(mod.types).entries[typeIdx]?.definition;
  if (layout?.kind !== "struct") throw new Error("Missing fixed module field struct");
  expect(layout.name).toBe("$ModuleFieldStorage");
  expect(layout.fields.length).toBeGreaterThan(1);
  expect(layout.fields.every(({ mutable, type }) => mutable && type.kind === "ref")).toBe(true);
  expect(storage.init).toHaveLength(layout.fields.length + 1);
  const seed = storage.init[0];
  expect(seed?.op).toBe("global.get");
  expect(
    storage.init
      .slice(0, -1)
      .every((op) => seed?.op === "global.get" && op.op === "global.get" && op.index === seed.index),
  ).toBe(true);
  expect(storage.init.at(-1)).toMatchObject({ op: "struct.new", typeIdx });
  expect(bind).toBeGreaterThanOrEqual(0);
  expect(generic).toBeGreaterThanOrEqual(0);
  const calls = (op: Instr, target: number) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === target;
  const hit = counter(mod, "fieldHits");
  let reads = 0;
  let clears = 0;
  let dispatches = 0;
  let entryProjections = 0;
  for (const [index, fn] of mod.functions.entries()) {
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "struct.get" && op.typeIdx === typeIdx) reads++;
      if (op.op === "struct.set" && op.typeIdx === typeIdx && index !== bind) clears++;
      if (op.op === "ref.as_non_null" && index === bind) entryProjections++;
      if (op.op === "br_table" && index === bind) {
        expect(op.targets).toEqual(layout.fields.map((_, i) => i));
        expect(op.defaultDepth).toBe(layout.fields.length);
        dispatches++;
      }
      if (op.op === "if" && op.else && op.then.some((item) => calls(item, bind))) op.else.unshift(...hit);
      if (op.op !== "block" || !op.body.some((item) => calls(item, bind))) return;
      const at = op.body.findIndex((item) => item.op === "br_on_non_null");
      const save = op.body[at - 1];
      if (at < 0 || save?.op !== "local.tee") return;
      op.body.splice(
        at,
        0,
        { op: "local.get", index: save.index },
        { op: "ref.is_null" },
        { op: "i32.eqz" },
        { op: "if", blockType: { kind: "empty" }, then: [...hit] },
      );
    });
  }
  expect(reads).toBeGreaterThan(8);
  expect(clears).toBeGreaterThan(0);
  expect(dispatches).toBe(1);
  expect(entryProjections).toBe(1);
  const binds = counter(mod, "binds");
  const body = mod.functions[bind]!.body;
  body.unshift(...binds);
  const fallback = body.findIndex((op) => calls(op, generic));
  expect(fallback).toBeGreaterThanOrEqual(0);
  body.splice(fallback, 0, ...counter(mod, "fieldMisses"));
  const bodyOf = (name: string) => {
    const fn = mod.functions.find((item) => item.name === name);
    if (!fn) throw new Error("Missing " + name);
    return fn.body;
  };
  // All three descriptors are warm by this call, including the two
  // formerly containing an object. None should require another lookup.
  bodyOf("primitives").unshift({ op: "i32.const", value: 0 }, binds.at(-1)!);
  const projections = new Map<number, Instr[]>();
  for (const name of ["first", "second"]) {
    const indices: number[] = [];
    walkInstructionDag(bodyOf(name), (op) => {
      if (op.op === "global.get" && mod.globals[op.index]?.name?.startsWith("moduleObject")) indices.push(op.index);
    });
    expect(indices).toHaveLength(1);
    projections.set(indices[0]!, counter(mod, name + "Hits"));
  }
  expect(projections.size).toBe(2);

  // The only compact allocation must stay lazy until enumeration.
  const enumeration = counter(mod, "enumerations");
  const compact = indexPhysicalTypes(mod.types).entries.find(({ definition }) => definition.name === "$CompactRecord");
  if (!compact) throw new Error("Missing compact record type");
  const created = counter(mod, "created");
  const seen = new WeakSet<Instr[]>();
  function observeTargets(body: Instr[]) {
    if (seen.has(body)) return;
    seen.add(body);
    for (let i = body.length - 1; i >= 0; i--) {
      const op = body[i]!;
      if (op.op === "struct.new" && op.typeIdx === compact!.typeIndex) body.splice(i, 0, ...created);
      const load = body[i - 3];
      if (op.op === "if" && load?.op === "global.get") {
        const hit = projections.get(load.index);
        if (hit) op.then.unshift(...hit);
      }
      walkChildren(op, observeTargets);
    }
  }
  for (const fn of mod.functions) observeTargets(fn.body);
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
  expect((exports.firstHits as WebAssembly.Global).value).toBe(7);
  expect((exports.secondHits as WebAssembly.Global).value).toBe(5);
  expect((exports.binds as WebAssembly.Global).value).toBe(0);
  expect((exports.fieldHits as WebAssembly.Global).value).toBeGreaterThanOrEqual(31);
  expect((exports.fieldMisses as WebAssembly.Global).value).toBeGreaterThan(0);
  expect((exports.created as WebAssembly.Global).value).toBe(1);
  expect((exports.enumerations as WebAssembly.Global).value).toBe(1);
  expect((exports.premature as WebAssembly.Global).value).toBe(0);
  expect((exports.materialized as WebAssembly.Global).value).toBe(1);
}

it.each([
  ["of a script", "", runnerOptions()],
  ["of a module that exports the variable (#9514)", "\nexport { state };", { ...runnerOptions(), scriptGoal: false }],
])(
  "reuses live fields through growth, replacement and reentry %s",
  async (_program, exported, options) => {
    const expected = runInNewContext(script + "\nout;");
    const emission = vi.spyOn(emitter, "emitBinary");
    try {
      const source = script + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;" + exported;
      const result = await compileAfterRpc(source, options);
      expect(result.errors.map((e) => e.message)).toEqual([]);
      expect(requiredPreparedEmission(result)).toBeDefined();
      expect(requiredPreparedAbortBodies(result)).toEqual([]);
      const mod = new WebAssembly.Module(result.binary);
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const instance = new WebAssembly.Instance(mod);
      expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
      const captured = lastEmitted(emission);
      if (!captured) throw new Error("Missing Wasm emission");
      observe(structuredClone(captured));
    } finally {
      emission.mockRestore();
    }
  },
  90_000,
);
