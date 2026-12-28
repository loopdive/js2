// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as construction from "../src/backend/wasmgc/program/record-construction.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { isLocalAccess, walkInstructionDag, walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

// Re-run the matcher on the actual lowered factory. Only the copy is altered.
// In particular an effect inserted after the call must not disappear on a hit.
function checkProof(
  [mod, slots, getter, types, functions, sites]: Parameters<typeof construction.specializeConstructors>,
  specialize: typeof construction.specializeConstructors,
) {
  const index = functions.findIndex((f) => f.name === "make");
  if (!sites.callers.has(index)) return false;
  const original = functions[index]!;
  const signature = indexPhysicalTypes(mod.types).entries[original.typeIdx]?.definition;
  if (signature?.kind !== "func") throw new Error("Missing factory signature");
  const probe = (
    change: (
      body: NeutralInstr[],
      ordinary: NeutralInstr[],
      call: number,
      bridge: NeutralInstr[],
      scratch: () => number,
    ) => void,
  ) => {
    const fn = structuredClone(original);
    let matched = false;
    const input = { ...mod, functions: [...mod.functions] };
    walkInstructionDag(fn.body, (op) => {
      if (matched || op.op !== "if") return;
      const i = op.then.findIndex((o) => o.op === "call" && o.prototypeMethod);
      if (
        i < 0 ||
        !op.then.some(
          (o) => o.op === "call" && o.funcIdx !== sites.factory && physicalFunctionIndex(mod, o.funcIdx) === getter,
        )
      )
        return;
      matched = true;
      const call = op.then[i]!;
      if (call.op !== "call") throw new Error("Missing call");
      const bridge = physicalFunctionIndex(mod, call.funcIdx);
      const wrapper = structuredClone(input.functions[bridge]!);
      input.functions[bridge] = wrapper;
      const block = wrapper.body[0];
      if (block?.op !== "block") throw new Error("Missing guarded bridge");
      change(fn.body, op.then, i, block.body, () => {
        const next = signature.params.length + fn.locals.length;
        fn.locals.push({ name: "spill", type: { kind: "i32" } });
        return next;
      });
    });
    expect(matched).toBe(true);
    const copy = [...functions];
    copy[index] = fn;
    specialize(input, slots, getter, [...types], copy, { ...sites, callers: new Set([index]) }, undefined, undefined);
    return copy[index] !== fn;
  };
  expect(probe(() => {})).toBe(true);
  expect(probe((_body, ops, i) => ops.splice(i + 2, 0, { op: "call", funcIdx: getter }))).toBe(false);
  expect(
    probe((_body, ops) => {
      ops[6] = { op: "call", funcIdx: getter };
    }),
  ).toBe(false);
  // (#9328) One test finds the ordinary prototype, whose arm is the allocation.
  const allocation = (ops: NeutralInstr[]) => {
    const branch = ops[7];
    if (branch?.op !== "if" || !branch.else || branch.then.length !== 2)
      throw new Error("Missing test for an ordinary prototype");
    return { at: 7, branch };
  };
  // A constructor operand cannot refer to a temporary filled by the skipped expansion.
  for (const slot of ["prototype", "receiver"]) {
    expect(
      probe((_body, ops, i) => {
        const { at } = allocation(ops);
        const save = ops[slot === "prototype" ? 4 : at + 1];
        if (save?.op !== "local.set" || i <= at + 4) throw new Error("Missing " + slot + " or argument");
        ops[i - 1] = { op: "local.get", index: save.index };
      }),
    ).toBe(false);
  }
  // The boolean must be read back from the same private i32 local.
  for (const same of [true, false]) {
    expect(
      probe((_body, ops, _i, _bridge, scratch) => {
        const { at } = allocation(ops);
        const index = scratch();
        ops.splice(at, 0, { op: "local.set", index }, { op: "local.get", index: same ? index : scratch() });
      }),
    ).toBe(same);
  }
  // Let the new object take the place of the callee or an argument, which the ordinary path would overwrite before the call.
  for (const operand of ["callee", "argument"]) {
    expect(
      probe((_body, ops, i) => {
        const { at } = allocation(ops);
        const save = ops[at + 1];
        const use = ops[operand === "callee" ? at + 3 : i - 1];
        if (use?.op !== "local.get" || save?.op !== "local.set") throw new Error("Missing receiver or operand");
        const receiver = save.index;
        walkInstructionDag(ops, (op) => {
          if (isLocalAccess(op) && op.index === receiver) op.index = use.index;
        });
      }),
    ).toBe(false);
  }
  // An inverted test must select the other arm. Changing both is equivalent.
  for (const swap of [false, true]) {
    expect(
      probe((_body, ops) => {
        const { at, branch } = allocation(ops);
        if (swap) [branch.then, branch.else] = [branch.else!, branch.then];
        ops.splice(at, 0, { op: "i32.eqz" });
      }),
    ).toBe(swap);
  }
  // Of two tests either may answer, and only a disjunction is known from one.
  for (const op of ["i32.or", "i32.and"] as const) {
    expect(
      probe((_body, ops) => {
        const { at } = allocation(ops);
        ops.splice(at, 0, ...structuredClone(ops.slice(at - 2, at)), { op });
      }),
    ).toBe(op === "i32.or");
  }
  for (const change of ["condition", "receiver"]) {
    expect(
      probe((_body, ops, i) => {
        const result = ops.at(-1);
        const arg = ops[i - 1];
        if (result?.op !== "if" || result.then.length !== 1 || arg?.op !== "local.get")
          throw new Error("Missing result discriminator or argument");
        if (change === "condition") ops.splice(-1, 0, { op: "i32.eqz" });
        else result.then[0] = arg;
      }),
    ).toBe(false);
  }
  expect(
    probe((_body, ops) => {
      allocation(ops).branch.then.push({ op: "br", depth: 0 });
    }),
  ).toBe(false);
  // The result may pass through a temporary of its own, but not come from another one.
  for (const same of [true, false]) {
    expect(
      probe((_body, ops, _i, _bridge, scratch) => {
        const index = scratch();
        ops.push({ op: "local.set", index }, { op: "local.get", index: same ? index : scratch() });
      }),
    ).toBe(same);
  }
  expect(probe((body) => body.push({ op: "return" }))).toBe(false);
  expect(
    probe((_body, _ops, _i, bridge) =>
      bridge.splice(-2, 0, { op: "object.null", type: COMPARABLE_OBJECT }, { op: "local.set", index: 0 }),
    ),
  ).toBe(false);
  return true;
}

const source = `
  "use strict";
  var out = "";
  function note(value) { out += "|" + value; }
  var Entry = function Entry(label, value, done) { this.label = label; this.value = value; this.done = done; };
  function make(label, value, done) { return new Entry(label, value, done); }
  function fromInput(input) { return new Entry("input", input.value, false); }
  function read(o) { note(o.label); note(o.value); note(o.done); note(o.tag); }
  // An extensible ordinary carrier is required for compact records.
  read(new String("probe"));
  Entry.prototype.tag = "initial";
  read(make("one", 1, false));
  var input = {};
  Object.defineProperty(input, "value", { get: function() { note("arg"); Entry.prototype = 7; return 2; } });
  read(fromInput(input));
  Object.prototype.tag = "default";
  Entry.prototype = null; read(make("null", 0, true));
  Entry.prototype = undefined; read(make("undefined", 0, true));
  Entry.prototype = "text"; read(make("string", 0, true));
  Entry.prototype = false; read(make("boolean", 0, true));
  delete Object.prototype.tag;
  Entry.prototype = { tag: "restored" };
  read(fromInput({ value: 3 }));

  // The setter must see the first write, run once, and keep the original prototype.
  Object.defineProperty(Entry.prototype, "value", { set: function(n) {
    note(this.label); note(n); note(this.done);
    Entry.prototype = { tag: "nested" };
    read(make("nested", 5, true));
    this.saved = n;
  }});
  var outer = make("outer", 4, false);
  read(outer); note(outer.saved);
  // Once the body starts, a throw cannot be retried through the ordinary path.
  Object.defineProperty(Entry.prototype, "value", { set: function(n) {
    note(this.label); note(n); throw "interrupted";
  }});
  try { make("throw", 7, false); } catch (error) { note(error); }

  var escaped;
  function Other(value) { this.label = "before"; this.value = 6; this.done = true; escaped = this; return value; }
  function replacing(value) { return new Other(value); }
  var foreign = { label: "after" };
  note(replacing(foreign) === foreign); read(escaped); note(replacing(0) === escaped);

  // Primitive reads request the normalizer used by compact record lowering.
  Object.defineProperty(Number.prototype, "tag", { get: function() { return 11; } });
  Object.defineProperty(Boolean.prototype, "tag", { get: function() { return 13; } });
  read(3); read(true);
`;

function guardedCalls(mod: WasmModule, name: string) {
  const fn = mod.functions.find((f) => f.name === name);
  if (!fn) throw new Error("Missing factory " + name);
  const calls = new Set<number>();
  walkInstructionDag(fn.body, (op) => {
    if (op.op !== "call") return;
    const target = absoluteFuncIndex(mod, op.funcIdx);
    if (mod.functions[target]!.name.startsWith("__try_construct_record_")) calls.add(target);
  });
  return [...calls];
}

// Record completed helper exits, excluding exceptions. Each 1 is a real
// constructed result, each 2 an early decline before ordinary construction.
function exits(captured: WasmModule) {
  const mod = structuredClone(captured);
  const sites = guardedCalls(mod, "make");
  expect(sites).toHaveLength(1);
  const factory = mod.functions.find((fn) => fn.name === "make")!;
  const fallback = mod.functions.findIndex((fn) => fn.name.endsWith("source-objects:js.object.create-default"));
  expect(fallback).toBeGreaterThanOrEqual(0);
  let defaults = 0;
  walkInstructions(factory.body, (op) => {
    if (op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === fallback) defaults++;
  });
  expect(defaults).toBe(1);
  expect(guardedCalls(mod, "fromInput")).toEqual(sites);
  expect(guardedCalls(mod, "replacing")).toEqual([]);
  const fn = mod.functions[sites[0]!]!;
  const block = fn.body[0];
  if (block?.op !== "block" || block.body.at(-1)?.op !== "return" || fn.body.at(-1)?.op !== "ref.null.eq")
    throw new Error("Missing guarded constructor exits");
  const index = mod.globals.length;
  mod.globals.push({ name: "trace", type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name: "trace", desc: { kind: "global", index } });
  const append = (value: number): Instr[] => [
    { op: "global.get", index },
    { op: "i32.const", value: 10 },
    { op: "i32.mul" },
    { op: "i32.const", value },
    { op: "i32.add" },
    { op: "global.set", index },
  ];
  block.body.splice(-1, 0, ...append(1));
  fn.body.splice(-1, 0, ...append(2));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  expect((exports.check as () => number)()).toBe(1);
  return (exports.trace as WebAssembly.Global).value;
}

it("uses the evaluated constructor operands once and recovers after a prototype miss", async () => {
  const expected = freshRealmOut(source);
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  const original = construction.specializeConstructors;
  let verified = false;
  const pass = vi.spyOn(construction, "specializeConstructors").mockImplementation((...args) => {
    if (!verified) verified = checkProof(args, original);
    return original(...args);
  });
  try {
    const result = await compileMultiAfterRpc(
      {
        "factory.mjs": `${source}\nexport function verify() { return out === ${JSON.stringify(expected)}; }`,
        "driver.ts": 'import {verify} from "./factory.mjs"; export function check():number {return +verify();}',
      },
      "driver.ts",
      { ...runnerOptions(), scriptGoal: false },
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const wasm = new WebAssembly.Module(Uint8Array.from(result.binary));
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports.check as () => number)()).toBe(1);
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing Wasm emission");
    expect(verified).toBe(true);
    expect(exits(captured)).toBe(122222111);
  } finally {
    pass.mockRestore();
    emission.mockRestore();
  }
}, 180_000);

it("returns the initialized record on a false field chain and runs the shared suffix on misses", async () => {
  const subject = `
    var Reader = function Reader(options) { this.options = options; };
    var Entry = function Entry(reader, start, data) {
      this.label = "entry"; this.start = start; this.end = 0;
      if (reader.options.extra) this.extra = data;
      if (reader.options.range) this.range = start;
    };
    Reader.prototype.make = function(start, data) { return new Entry(this, start, data); };
    Reader.prototype.warm = function() {
      return ${Array.from({ length: 10 }, () => "this.options.extra + this.options.range").join(" + ")}
        + this.a + this.b + this.c + this.d + this.e + this.f + this.g + this.h + this.i;
    };
    var text = new String("probe");
    ${Array.from({ length: 132 }, (_, i) => `Reader.prototype.k${i} = ${i};`).join("\n")}
    function inspect(record) {
      return record.label === "entry" && record.end === 0 ? record.start : -1;
    }
    function self() {return this;}
    function witness() {
      var calls = 0, options = {};
      Object.defineProperty(options, "extra", {value: false, writable: true, configurable: true});
      Object.defineProperty(options, "range", {value: false, writable: true, configurable: true});
      var reader = new Reader(options);
      reader.warm();
      if (self.call(reader) !== reader) return -4;
      var a = reader.make(1, 10), b = reader.make(2, 20), c = reader.make(3, 30), d = reader.make(4, 40);
      // Change the prototype payload without replacing the constructor bag.
      var original = Entry.prototype, alias = Entry;
      alias.prototype = { updated: true };
      var replaced = reader.make(9, 90);
      if (replaced.updated !== true || Object.getPrototypeOf(replaced) !== alias.prototype) return -2;
      alias.prototype = original;
      reader.make(10, 100); reader.make(11, 110);
      // A structural write through the original parent retires the row.
      var intercepted = 0;
      Object.defineProperty(original, "start", { configurable:true, set:function(v) { intercepted += v; } });
      var fromSetter = reader.make(12, 120);
      if (intercepted !== 12 || fromSetter.start !== undefined) return -3;
      delete original.start;
      reader.make(13, 130); reader.make(14, 140);
      options.range = true;
      var e = reader.make(5, 50);
      Object.defineProperty(options, "extra", {get: function() { calls++; return true; }});
      var f = reader.make(6, 60);
      delete options.extra;
      Object.defineProperty(options, "extra", {get: function() { calls++; throw 7; }});
      try { reader.make(8, 80); } catch (error) { calls += error; }
      // A read by a computed key keeps an entry and its reader general objects, which have records (#9150).
      if (d[text[0]] !== undefined || reader[text[0]] !== undefined) return -1;
      return inspect(text) + inspect(a) + inspect(b) + inspect(c) + inspect(d) + inspect(e) +
        e.range + f.extra + f.range + calls * 100;
    }
  `;
  const spy = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileFixture(
      subject + "\nexport { witness, Entry };",
      `
        import {witness} from "./scanner.mjs";
        const slots: any = [];
        export function field(handle: number, key: number): number { return +slots[handle][slots[key]]; }
        export function check(): number { return +witness(); }
      `,
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(lastEmitted(spy));
    if (!mod) throw new Error("Missing Wasm emission");
    const suffix = mod.functions.findIndex(({ name }) => name.endsWith("__initialized_record"));
    expect(suffix).toBeGreaterThanOrEqual(0);
    const bag = mod.globals.findIndex((g) => g.name === "recordParentConstructorBag");
    expect(bag).toBeGreaterThanOrEqual(0);
    const reuse = counter(mod, "constructorHits");
    let warmReturns = 0;
    for (const fn of mod.functions) {
      if (!fn.name.startsWith("__try_construct_record_")) continue;
      walkInstructionDag(fn.body, (op) => {
        if (
          op.op === "block" &&
          op.body.at(-1)?.op === "br" &&
          op.body.some((o) => o.op === "global.get" && o.index === bag)
        ) {
          op.body.splice(-1, 0, ...reuse);
        }
        if (
          op.op !== "block" ||
          !op.body.some((call) => call.op === "call" && absoluteFuncIndex(mod, call.funcIdx) === suffix)
        )
          return;
        const preflight = op.body
          .slice()
          .reverse()
          .find((candidate) => candidate.op === "block" && candidate.body.at(-1)?.op === "return");
        if (preflight?.op !== "block" || preflight.body.at(-2)?.op !== "local.get") return;
        preflight.body.splice(-2, 0, ...counter(mod, "initializedReturn"));
        warmReturns++;
      });
    }
    expect(warmReturns).toBe(1);
    mod.functions[suffix]!.body.unshift(...counter(mod, "initializedMiss"));
    const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports.check as () => number)()).toBe(985);
    expect((exports.constructorHits as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.initializedReturn as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.initializedMiss as WebAssembly.Global).value).toBeGreaterThan(0);
  } finally {
    spy.mockRestore();
  }
}, 60_000);
