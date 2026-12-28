// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { counter } from "./helpers/prepared-wasm-counter.js";
import { expect, it, vi } from "vitest";
import { receiverPaths } from "../src/backend/wasmgc/program/receiver-paths.js";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  var out = "", calls = 0, coercions = 0;
  function note(v) { out += "|" + v; }
  function direct(left, holder) { return left === holder.item; }
  function saved(left, holder) { var right = holder.item; return left === right; }
  function after(left, holder, change) { var right = holder.item; change(holder); return left === right; }
  function compare(left, right) {
    box.item = right; note(direct(left, box)); note(saved(left, box));
  }
  // Exercise the standalone realm's method and numeric consumers alongside the field reads.
  function append(list) { return list.push(1); }
  var values = []; note(append(values)); note(values.length + 2);
  var first = {id: 1}, alias = first, other = {id: 1};
  var box = {item: first}, second = {extra: 1, item: other};
  first.valueOf = function() { coercions++; return 0; };
  first.toString = function() { coercions++; return "same"; };
  compare(alias, first); compare(other, first); compare(0, first); compare(first, 0);
  compare(null, first); compare(undefined, first); compare("same", first); note(coercions);
  note(direct(other, second)); note(saved(first, second));
  note(after(other, second, function(o) { o.item = first; })); note(direct(other, second));

  function join(part) { return "he" + part; }
  compare(NaN, NaN); compare(-0, +0); compare(0, -0); compare(2.5, 2.5);
  compare("hello", join("llo")); compare("hello", join("lp")); compare(true, true); compare(false, 0);
  compare(null, null); compare(undefined, undefined); compare(null, undefined);
  compare(BigInt("0x3"), BigInt("3")); compare(3, BigInt("3"));
  var sym = Symbol("id"), wrapped = new String("hello");
  compare(sym, sym); compare(sym, Symbol("id")); compare("hello", wrapped); compare(wrapped, wrapped);
  compare(first, first); compare(first, other); compare(other, other);
  note(direct(undefined, 1)); note(direct(undefined, true)); note(direct(undefined, "x"));

  var child = Object.create(box);
  Object.defineProperty(box, "item", {configurable: true, get: function() {
    calls++; note(this === child); note(direct(first, second));
    return calls === 1 ? other : "hello";
  }});
  note(direct(other, child)); note(saved("hello", child)); note(calls);
  Object.defineProperty(child, "item", {configurable: true, value: first});
  note(direct(alias, child)); delete child.item; note(direct("hello", child));
  Object.defineProperty(box, "item", {get: function() { calls++; throw 42; }});
  try { note(saved(first, child)); } catch (e) { note("caught" + e); }
  try { note(direct(first, null)); } catch (e) { note(e.name); }
  note(calls); note(coercions);
`;

// Count the actual ref.eq outcomes and the original comparison inside the shared guard.
function observe(mod: WasmModule) {
  const helper = mod.functions.findIndex((fn) => fn.name === "__same_read_object");
  const generic = mod.functions.findIndex((fn) => fn.name === "__js_strict_eq");
  expect(helper).toBeGreaterThanOrEqual(0);
  expect(generic).toBeGreaterThanOrEqual(0);
  const calls = (op: Instr, target: number) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === target;
  for (const name of ["direct", "saved", "after"]) {
    const fn = mod.functions.find((item) => item.name === name);
    if (!fn) throw new Error("Missing " + name);
    let guarded = false;
    walkInstructionDag(fn.body, (op) => {
      guarded ||= calls(op, helper);
    });
    expect(guarded, name).toBe(true);
  }
  const same = counter(mod, "same"),
    different = counter(mod, "different"),
    fallback = counter(mod, "fallback");
  function instrument(body: Instr[]) {
    for (let i = body.length - 1; i >= 0; i--) {
      const op = body[i]!;
      walkChildren(op, instrument);
      if (calls(op, generic)) body.splice(i, 0, ...fallback);
      if (op.op === "ref.eq") {
        body.splice(i + 1, 0, {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [...same, { op: "i32.const", value: 1 }],
          else: [...different, { op: "i32.const", value: 0 }],
        });
      }
    }
  }
  instrument(mod.functions[helper]!.body);
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  const exports = new WebAssembly.Instance(wasm).exports;
  (exports.__module_init as () => void)();
  for (const key of ["same", "different", "fallback"])
    expect((exports[key] as WebAssembly.Global).value, key).toBeGreaterThan(0);
}

it("guards direct and saved property comparisons without replaying getters or coercing objects", async () => {
  const expected = freshRealmOut(script);
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;",
      runnerOptions(),
    );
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
}, 90_000);

it("shares repeated local provenance queries while respecting the remaining search depth", () => {
  const ops: NeutralInstr[] = [
    { op: "call", funcIdx: 1 },
    { op: "local.set", index: 0 },
  ];
  for (let i = 1; i <= 6; i++) {
    for (let j = 0; j < 6; j++) ops.push({ op: "local.get", index: i - 1 }, { op: "local.set", index: i });
  }
  ops.push({ op: "local.get", index: 6 });
  let visits = 0;
  const { fromProperty } = receiverPaths(ops, (call) => {
    visits++;
    return call.funcIdx === 1;
  });
  expect(fromProperty(ops, ops.length - 1)).toBe(true);
  expect(fromProperty(ops, ops.length - 1, 5)).toBe(false);
  expect(fromProperty(ops, ops.length - 1)).toBe(true);
  expect(visits).toBe(1);
});
