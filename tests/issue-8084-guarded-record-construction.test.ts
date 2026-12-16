// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as construction from "../src/backend/wasmgc/program/record-construction.js";
import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

// Re-run the matcher on the actual lowered factory. Only the copy is altered.
// In particular an effect inserted after the call must not disappear on a hit.
function checkProof(
  [mod, slots, getter, functions, sites]: Parameters<typeof construction.specializeConstructors>,
  specialize: typeof construction.specializeConstructors,
) {
  const index = functions.findIndex((f) => f.name === "make");
  if (!sites.callers.has(index)) return false;
  const original = functions[index]!;
  const probe = (change: (body: Instr[], ordinary: Instr[], call: number, bridge: Instr[]) => void) => {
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
      change(fn.body, op.then, i, block.body);
    });
    expect(matched).toBe(true);
    const copy = [...functions];
    copy[index] = fn;
    specialize(input, slots, getter, copy, { ...sites, callers: new Set([index]) });
    return copy[index] !== fn;
  };
  expect(probe(() => {})).toBe(true);
  expect(probe((_body, ops, i) => ops.splice(i + 2, 0, { op: "call", funcIdx: getter }))).toBe(false);
  expect(
    probe((_body, ops) => {
      ops[6] = { op: "call", funcIdx: getter };
    }),
  ).toBe(false);
  // A constructor operand cannot refer to a temporary filled by the skipped expansion.
  for (const slot of [4, 8]) {
    expect(
      probe((_body, ops, i) => {
        const save = ops[slot];
        if (save?.op !== "local.set" || i <= 11) throw new Error("Missing allocation temporary or argument");
        ops[i - 1] = { op: "local.get", index: save.index };
      }),
    ).toBe(false);
  }
  expect(
    probe((_body, ops) => {
      const branch = ops[7];
      if (branch?.op !== "if") throw new Error("Missing allocation discriminator");
      branch.then.push({ op: "br", depth: 0 });
    }),
  ).toBe(false);
  expect(probe((body) => body.push({ op: "return" }))).toBe(false);
  expect(
    probe((_body, _ops, _i, bridge) => bridge.splice(-2, 0, { op: "ref.null.eq" }, { op: "local.set", index: 0 })),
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
    const wasm = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports.check as () => number)()).toBe(1);
    const captured = emission.mock.calls.at(-1)?.[0];
    if (!captured) throw new Error("Missing Wasm emission");
    expect(verified).toBe(true);
    expect(exits(captured)).toBe(12111);
  } finally {
    pass.mockRestore();
    emission.mockRestore();
  }
}, 180_000);
