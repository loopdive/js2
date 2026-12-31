// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  var out = "", visits = 0;
  function note(value) { out += "|" + value; }
  function read(o) { return o.foo; }
  // Request the shared property-read normalizer and the receiver layout.
  note(read(new Number(1))); note(read(new Boolean(false))); note(read(new String("s")));
  function C(o) { this.options = o; }
  // The tests of fields are for programs with compact records; those with wide records read fields another way (#9685).
  function Small() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; }
  new Small();
  ${Array.from({ length: 132 }, (_, i) => `C.prototype.f${i} = ${i};`).join("\n")}
  C.prototype.touch = function() {
    note(this.f0); note(this.f1); note(this.f2); note(this.f3); note(this.f4); note(this.f5);
  };
  C.prototype.check = function(x) {
    if (this.options.foo) { note("first"); this.options.bar = true; }
    if (this.options.bar) { note("second"); }
    return x;
  };
  C.prototype.interrupted = function(change) {
    if (this.options.foo) { note("before"); }
    change(this);
    if (this.options.bar) { note("after"); }
    return this;
  };
  var options = { foo: false, bar: false }, host = new C(options);
  function probe() { note(host.check(++visits)); }
  host.touch(); probe(); probe();
  options.bar = null; probe();
  options.foo = true; probe();
  host.options = { foo: false, bar: false };
  host.interrupted(function(o) { o.options.bar = true; });
  probe();
  // baz and bar start in the same bucket. A wrong-key false cannot hide a true bar.
  host.options = { foo: false, baz: false, bar: true }; probe();
  var parent = { bar: true }, child = Object.create(parent);
  child.foo = false; child.bar = false; host.options = child; probe();
  delete child.bar; probe(); parent.bar = false; probe(); child.bar = true; probe();

  Object.defineProperty(child, "foo", { get: function() {
    note("get"); host.options = { foo: false, bar: false }; probe();
    host.options.bar = true;
    return false;
  }});
  probe();
  Object.defineProperty(host.options, "bar", { get: function() { note("throw"); throw 42; }});
  try { probe(); } catch (e) { note(e); }
  host.options = null;
  try { probe(); } catch (e) { note(e instanceof TypeError); }
  Object.defineProperty(host, "options", { configurable: true, get: function() {
    note("root"); delete this.options; this.options = { foo: false, bar: true };
    return { foo: false, bar: false };
  }});
  probe(); probe();
`;

function observe(mod: WasmModule) {
  const test = mod.functions.findIndex((fn) => fn.name === "__test_literal_field");
  expect(test).toBeGreaterThanOrEqual(0);
  const candidates = mod.functions.filter(
    (fn) => fn.body.filter((op) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === test).length === 2,
  );
  // The method with an intervening callback must keep both original tests.
  expect(candidates).toHaveLength(2);
  let groups = 0;
  for (const { body } of candidates) {
    for (const [index, op] of body.entries()) {
      if (op.op !== "block" || op.blockType.kind !== "empty" || op.body.at(-1)?.op !== "return") continue;
      groups++;
      op.body.splice(-1, 0, ...counter(mod, "fast"));
      body.splice(index + 1, 0, ...counter(mod, "fallback"));
    }
  }
  expect(groups).toBe(1);
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  const exports = new WebAssembly.Instance(wasm).exports;
  (exports.__module_init as () => void)();
  return ["fast", "fallback"].map((key) => (exports[key] as WebAssembly.Global).value as number);
}

it("skips only proven false chains and resumes the original tests in order on a miss", async () => {
  const expected = runInNewContext(script + "\n({ out, visits });");
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif (out !== " + JSON.stringify(expected.out) + ") throw 1;",
      runnerOptions(),
    );
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    (new WebAssembly.Instance(mod).exports.__module_init as () => void)();

    const [fast, fallback] = observe(structuredClone(lastEmitted(emission)!));
    expect(fast).toBeGreaterThan(0);
    expect(fallback).toBeGreaterThan(0);
    expect(fast! + fallback!).toBe(expected.visits);
  } finally {
    emission.mockRestore();
  }
}, 90_000);
