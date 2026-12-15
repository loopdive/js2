// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import {
  collectPropertyReadProfile,
  type PropertyReadProfiling,
} from "../src/backend/wasmgc/program/property-read-profile.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import type { WasmModule } from "../src/ir/types.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/wasm/model/instructions.js";

function fixture(extraKeys: number, target = "C.prototype") {
  // Include primitive reads and a string wrapper so the normalizer and its
  // ordinary-object guard are both needed in this closed module.
  return `
    "use strict";
    var out = "", calls = 0;
    function note(value) { out += "|" + value; }
    Object.defineProperty(Number.prototype, "test", {get: function() { return 11; }});
    Object.defineProperty(String.prototype, "test", {get: function() { return 12; }});
    Object.defineProperty(Boolean.prototype, "test", {get: function() { return 13; }});
    function read(value) { return value.test; }
    note(read(1)); note(read("a")); note(read(new String("a"))); note(read(true));

    function C(n) { this.x = n; this.added32 = 4; this.added87 = 5; this.added5 = 6; }
    var other = {};
    ${Array.from({ length: extraKeys }, (_, i) => `${target}.f${i} = ${i};`).join("\n")}
    C.prototype.y = 31; C.prototype.inherited = 81;
    C.prototype.readX = function() { return this.x; };
    C.prototype.readY = function() { return this.y; };
    C.prototype.readCollision = function() { return this.added5; };
    C.prototype.readPair = function() { return this.x + ":" + this.y + ":" + this.inherited; };
    C.prototype.around = function(fn) { var before = this.y; fn(this); return before + ":" + this.y; };
    C.prototype.action = function() { return this.x + 1; };
    C.prototype.run = function() { return this.action(); };

    var a = new C(5), b = new C(7);
    note(read(a)); note(a.readPair()); note(a.readPair()); note(b.readPair());
    note(a.run()); note(a.run()); a.x = 9; note(a.readX()); note(a.run());
    note(a.readCollision()); note(a.readCollision());
    C.prototype.y = 32; note(a.readY());
    note(a.around(function(o) { o.y = 45; }));
    note(a.around(function(o) { delete o.y; }));
    note(a.around(function() {
      Object.defineProperty(C.prototype, "y", {configurable: true, get: function() { calls++; return this.x; }});
    }));
    note(a.readY()); note(b.readY()); note(calls);
    Object.defineProperty(C.prototype, "y", {configurable: true, writable: true, value: 72});
    note(a.readY()); note(a.readY()); delete C.prototype.y; note(a.readY()); C.prototype.y = 71; note(a.readY());

    delete a.added5; note(a.readCollision()); a.added5 = 11; note(a.readCollision()); note(a.readCollision());
    Object.defineProperty(a, "x", {configurable: true, get: function() { calls++; return 107; }});
    note(a.readX()); note(a.readX()); note(calls); delete a.x; a.x = 25; note(a.readX()); note(a.readX());
    C.prototype.action = function() { return this.x + 3; }; note(a.run()); note(a.run());
    a.action = function() { return 28 + this.x; }; note(a.run()); delete a.action; note(a.run());
    ${Array.from({ length: 50 }, (_, i) => `a.more${i} = ${i};`).join("\n")}
    note(a.readPair()); note(a.readCollision()); note(a.readCollision());
    note(a.around(function(o) { note(b.readY()); o.y = undefined; })); note(a.readY()); a.y = null; note(a.readY());
    Object.defineProperty(a, "x", {get: function() { calls++; throw 456; }});
    try { note(a.readX()); } catch(e) { note("caught" + e); }
    note(calls);
  `;
}

function counter(mod: WasmModule, name: string): Instr[] {
  const index = mod.globals.length;
  mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name, desc: { kind: "global", index } });
  return [{ op: "global.get", index }, { op: "i32.const", value: 1 }, { op: "i32.add" }, { op: "global.set", index }];
}

// Count actual direct reads and calls into the original generic continuation.
// A match against V8 alone would also pass if every read missed its slot.
function observedReads(mod: WasmModule) {
  const bind = mod.functions.findIndex((fn) => fn.name === "__bind_layout");
  const generic = mod.functions.findIndex((fn) => fn.name === "__get_with_property_read_base");
  expect(bind).toBeGreaterThanOrEqual(0);
  expect(generic).toBeGreaterThanOrEqual(0);
  const calls = (op: Instr, target: number) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === target;
  const own = counter(mod, "ownHits");
  const inherited = counter(mod, "inheritedHits");
  const literal = (index: number, name: string) =>
    mod.globals[index]!.init.some((op) => op.op === "i32.const" && op.value === nativeStringLiteralHash(name));
  for (const fn of mod.functions) {
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "if" || !op.else || !op.then.some((item) => calls(item, bind))) return;
      const key = op.then[1];
      if (key?.op !== "global.get") return;
      // These two keys are only ever defined on the instance and prototype respectively.
      if (literal(key.index, "x")) op.else.unshift(...own);
      if (literal(key.index, "inherited")) op.else.unshift(...inherited);
    });
  }
  const body = mod.functions[bind]!.body;
  const fallback = body.findIndex((op) => calls(op, generic));
  expect(fallback).toBeGreaterThanOrEqual(0);
  body.splice(fallback, 0, ...counter(mod, "fallbacks"));
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const exports = new WebAssembly.Instance(wasm).exports;
  (exports.__module_init as () => void)();
  return {
    own: (exports.ownHits as WebAssembly.Global).value,
    inherited: (exports.inheritedHits as WebAssembly.Global).value,
    fallbacks: (exports.fallbacks as WebAssembly.Global).value,
  };
}

async function run(source: string, propertyReadProfiling?: PropertyReadProfiling) {
  await new Promise<void>((ready) => setImmediate(ready));
  const expected = runInNewContext(`${source}\nout;`);
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compile(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
      backend: "wasmgc",
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      fileName: "test.js",
      allowJs: true,
      scriptGoal: true,
      sourceMap: false,
      optimize: false,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
      ...(propertyReadProfiling && { propertyReadProfiling }),
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod);
    const init = instance.exports.__module_init as () => void;
    expect(() => init()).not.toThrow();
    const captured = emission.mock.calls.at(-1)?.[0];
    if (!captured) throw new Error("Missing Wasm emission");
    return { captured, instance, digest: createHash("sha256").update(result.binary).digest("hex") };
  } finally {
    emission.mockRestore();
  }
}

it("reuses live descriptors across calls and invalidates hoisted slots during reentrant mutations", async () => {
  const result = observedReads(structuredClone((await run(fixture(132))).captured));
  expect(result.own).toBeGreaterThan(0);
  expect(result.inherited).toBeGreaterThan(0);
  expect(result.fallbacks).toBeGreaterThan(0);
});

it("keeps the same method reads on the ordinary path for small prototypes", async () => {
  const result = observedReads(structuredClone((await run(fixture(132, "other"))).captured));
  expect(result.own).toBe(0);
  expect(result.inherited).toBe(0);
  expect(result.fallbacks).toBeGreaterThan(0);
});

it("omits the layout and its miss path entirely when there are few static writes", async () => {
  const { captured: mod } = await run(fixture(0));
  expect(mod.functions.some(({ name }) => name === "__get_with_property_read_base")).toBe(true);
  expect(mod.functions.some(({ name }) => name === "__bind_layout" || name === "__retire_layout")).toBe(false);
});

it("profiles remaining reads against the module with live receiver slots", async () => {
  const source =
    fixture(132) +
    `
    C.prototype.scale = function() { return this.x * 2; };
    function readOther(o) { return o.left; }
    var receiver = new C(7), input = {left:4}, total = 0;
    for (var j = 0; j < 512; j++) total += receiver.scale() + readOther(input);
    note(total);
    Object.defineProperty(input, "left", { get: function() { calls++; return receiver.readY(); } });
    note(readOther(input)); note(calls);
  `;
  const plain = await run(source);
  const training = await run(source, { mode: "instrument" });
  const profile = collectPropertyReadProfile(training.instance);
  expect(profile.moduleSha256).toBe(plain.digest);
  expect(profile.sites.some(([calls, hits]) => calls >= 512 && hits === 512)).toBe(true);
  const optimized = await run(source, { mode: "use", profile });
  expect(optimized.digest).not.toBe(plain.digest);
  expect(Object.keys(optimized.instance.exports)).toEqual(Object.keys(plain.instance.exports));
  const reads = observedReads(structuredClone(optimized.captured));
  expect(reads.own).toBeGreaterThan(0);
  expect(reads.inherited).toBeGreaterThan(0);
}, 180_000);
