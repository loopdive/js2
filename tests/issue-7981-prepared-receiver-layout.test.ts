// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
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
import { i32Const, ifEmpty, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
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
    var fill = ${target};
    ${Array.from({ length: extraKeys }, (_, i) => `fill.f${i} = ${i};`).join("\n")}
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
    a.x = null; note(a.readX()); note(a.readX());
    a.x = undefined; note(a.readX()); note(a.readX()); a.x = 9; note(a.readX());
    Object.defineProperty(a, "x", {configurable: true, get: function() { calls++; return 107; }});
    note(a.readX()); note(a.readX()); note(calls); delete a.x; a.x = 25; note(a.readX()); note(a.readX());
    C.prototype.action = function() { return this.x + 3; }; note(a.run()); note(a.run());
    a.action = function() { return 28 + this.x; }; note(a.run()); delete a.action; note(a.run());
    for (var k = 0; k < 50; k++) a["more" + k] = k;
    note(a.readPair()); note(a.readCollision()); note(a.readCollision());
    note(a.around(function(o) { note(b.readY()); o.y = undefined; })); note(a.readY()); a.y = null; note(a.readY());
    Object.defineProperty(a, "x", {get: function() { calls++; throw 456; }});
    try { note(a.readX()); } catch(e) { note("caught" + e); }
    note(calls);

    var seen = 0;
    C.prototype.readLive = function() { return this.live; };
    Object.defineProperty(C.prototype, "live", {get: function() {
      note(this === a);
      if (++seen !== 2) return null;
      Object.defineProperty(this, "live", {configurable: true, get: function() {
        note(this === a);
        Object.defineProperty(this, "live", {get: function() { return undefined; }});
        return this.readLive();
      }});
      return this.readLive();
    }});
    note(a.readLive()); note(a.readLive()); note(a.readLive());
    delete a.live; note(a.readLive());
    Object.defineProperty(a, "live", {get: function() { throw 93; }});
    try { note(a.readLive()); } catch(e) { note(e); }
    Object.defineProperty(a, "y", {set: function() { throw 88; }});
    note(a.readY()); note(a.readY());
  `;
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
  let liveSlot = -1;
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
      const slot = op.then[3];
      if (literal(key.index, "live") && slot?.op === "i32.const") liveSlot = slot.value;
    });
  }
  // Isolate this.live so setter-only reads and misses can still take the ordinary path.
  expect(liveSlot).toBeGreaterThanOrEqual(0);
  const getter = mod.functions.findIndex((fn) => fn.name === "__call_fn_method_0");
  const find = mod.functions.findIndex((fn) => fn.name === "__ordinary_object_findOwn");
  const live = (id: string): Instr[] => [localGet(3), i32Const(liveSlot), { op: "i32.eq" }, ifEmpty(counter(mod, id))];
  const direct = live("liveGetters");
  const probes = live("liveProbes");
  const fallback = [...counter(mod, "fallbacks"), ...live("liveFallbacks")];
  function instrument(ops: Instr[]) {
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i]!;
      walkChildren(op, instrument);
      if (calls(op, getter)) ops.splice(i, 0, ...direct);
      if (calls(op, find)) ops.splice(i, 0, ...probes);
      if (calls(op, generic)) ops.splice(i, 0, ...fallback);
    }
  }
  instrument(mod.functions[bind]!.body);
  const wasm = new WebAssembly.Module(Uint8Array.from(binaryEmitter.emitBinary(mod)));
  const exports = new WebAssembly.Instance(wasm).exports;
  (exports.__module_init as () => void)();
  const count = (id: string) => (exports[id] as WebAssembly.Global).value as number;
  return {
    own: count("ownHits"),
    inherited: count("inheritedHits"),
    fallbacks: count("fallbacks"),
    getters: count("liveGetters"),
    probes: count("liveProbes"),
    liveFallbacks: count("liveFallbacks"),
  };
}

async function run(source: string, propertyReadProfiling?: PropertyReadProfiling) {
  const expected = runInNewContext(`${source}\nout;`);
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileAfterRpc(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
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

// These two programs require at least 128 distinct static stores to select the layout.
const layoutCompileTimeout = 90_000;

it(
  "reuses live descriptors across calls and invalidates hoisted slots during reentrant mutations",
  async () => {
    const result = observedReads(structuredClone((await run(fixture(132))).captured));
    expect(result.own).toBeGreaterThan(0);
    expect(result.inherited).toBeGreaterThan(0);
    expect(result.fallbacks).toBeGreaterThan(0);
    expect(result.getters).toBe(7); // Three inherited, three own (including re-entry), one throwing.
    expect(result.probes).toBe(6); // Two inherited bindings (two probes each) and two own bindings.
    expect(result.liveFallbacks).toBe(0);
  },
  layoutCompileTimeout,
);

it(
  "keeps the same method reads on the ordinary path for small prototypes",
  async () => {
    const result = observedReads(structuredClone((await run(fixture(132, "other"))).captured));
    expect(result.own).toBe(0);
    expect(result.inherited).toBe(0);
    expect(result.fallbacks).toBeGreaterThan(0);
    expect(result.getters).toBe(0);
    expect(result.liveFallbacks).toBe(7);
  },
  layoutCompileTimeout,
);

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
