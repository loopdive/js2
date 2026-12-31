// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { emitGc, neutralModule } from "./helpers/neutral-programs.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { finalizeInternalGcProgram } from "../src/backend/wasmgc/program/internal-gc-carriers.js";
import {
  collectPropertyReadProfile,
  type PropertyReadProfiling,
} from "../src/backend/wasmgc/program/property-read-profile.js";
import * as emitter from "../src/emit/binary.js";
import type { WasmModule } from "../src/ir/types.js";
import { unpackModule } from "../src/wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  var output = "", calls = 0;
  function report(x) { output += "|" + x; }
  function tag(x) { return x.label; }
  report(tag(2)); report(tag("abc")); report(tag(new String("")));
  try { tag(null); } catch (e) { report(e.name); }
  function append(x) { return x.push(9); }
  var list = [], original = list.push;
  report(append(list)); list.push = original; report(append(list)); report(list.length);
  var other = { v: 3, push: function(n) { return this.v + n; } };
  report(append(other));
  Object.defineProperty(other, "push", {get: function() {
    calls++; return function(n) { return this.v - n; };
  }});
  report(append(other)); report(calls);
  try { append({ push: null }); } catch (e) { report(e.name); }
  calls = 0;
  // Include dynamic construction and a compact record so the ordinary factory
  // also considers secondary receivers after compact allocation.
  function Point(x) { this.x = x; this.y = 2; this.z = 3; }
  function allocate(C, x, again) { return again ? allocate(C, x) : new C(x); }
  var point = new Point(1);
  report(point.x); report(allocate(Point, 4).y);
  function Holder(data) { this.data = data; }
  ${Array.from({ length: 130 }, (_, i) => `Holder.prototype.h${i} = ${i};`).join("\n")}
  // The numeric comparison can split sample into variants reached by tail calls.
  // Observe their actual results in a single recursive function that stays out of line.
  function observe(x, again) { return again ? observe(x) : x; }
  function sample(x, again) { return again ? sample(x) : x < 0 ? new Walker() : {x:x}; }
  Holder.prototype.follow = function() {
    return this.data.leaf + this.data.leaf + this.data.leaf + this.data.leaf +
           this.data.leaf + this.data.leaf + this.data.leaf + this.data.leaf;
  };
  Holder.prototype.matches = function(other) { return this.data === other; };
  var value = {leaf:7}, h = new Holder(value);
  report(h.follow());
  delete value.leaf; Object.prototype.leaf = 13;
  report(h.follow()); value.leaf = 16; report(h.follow()); delete Object.prototype.leaf;
  h.data = null; try { h.follow(); } catch (e) { report(e.name); }
  function same(x, y) { h.data = x; report(h.matches(y)); }
  var sym = Symbol("symbol"), fn = function() { return 1; };
  same(h, h); same(value, h); same({}, {}); same(value, value);
  same(NaN, NaN); same(-0, 0); same(3, 3.0); same(3, BigInt("3")); same(BigInt("0x3"), BigInt("3"));
  same("xy", "x" + "y"); same(new String("xy"), "xy"); same(null, null);
  same(undefined, undefined); same(null, undefined); same(false, 0);
  same(sym, sym); same(sym, Symbol("symbol")); same(fn, fn); same(fn, function() { return 1; });
  h.data = value;
  function compareAfterCall(holder, callback) {
    var before = holder.data;
    return before === callback();
  }
  report(compareAfterCall(h, function() { h.data = {leaf: 8}; return value; }));
  Object.defineProperty(h, "data", {get: function() { calls++; return calls < 2 ? value : "z"; }});
  report(h.matches(value)); report(h.matches("z")); report(calls);
  var total = 0;
  for (var i = 0; i < 128; i++) total += observe(sample(i)).x;
  report(total);
  // Too many fields for a compact record. The shorter prototype should get a private
  // view only when the program already supports layouts for the large one.
  function Walker() {
    this.index = 3; this.base = 4;
    ${Array.from({ length: 16 }, (_, i) => `this.f${i} = ${i};`).join("\n")}
  }
  ${Array.from({ length: 7 }, (_, i) => `Walker.prototype.m${i} = function() { return this.f${i}; };`).join("\n")}
  Walker.prototype.offset = function(i) { return this.base + i; };
  Walker.prototype.read = function() { return this.offset(this.index); };
  Walker.prototype.at = function(i) { return this.base + i; };
  Walker.prototype.lookup = function(i) { return this.at(i); };
  var walker = observe(sample(-1)), alias = walker, events = "";
  // The string-method name is saved before the nested fallback.
  report("xyz".at(1)); report(walker.lookup(1)); report(walker.lookup(2));
  Object.defineProperty(alias, "at", {configurable: true, get: function() {
    report(this === walker); delete this.at; report(walker.lookup(3));
    return function(i) { return this.index - i; };
  }});
  report(walker.lookup(4)); report(walker.lookup(5));
  report(walker.read()); report(walker.read());
  alias["index"] = 7; report(walker.read());
  delete alias.base; Walker.prototype.base = 10; report(walker.read());
  alias.base = 22; report(walker.read());
  Object.defineProperty(alias, "offset", {get: function() {
    events += "M"; alias.base++; return Walker.prototype.offset;
  }});
  Object.defineProperty(alias, "index", {get: function() {
    events += "I"; return alias.offset(2);
  }, configurable: true});
  report(walker.read()); report(events);
  Object.defineProperty(alias, "index", {get: function() {
    events += "X"; throw 42;
  }});
  try { walker.read(); } catch (e) { report(e); }
  report(events); report(alias === walker);
  function control(obj, again) { return again ? control(obj) : obj.left; }
  var input = {left:4}, sum = 0;
  for (var j = 0; j < 512; j++) sum += control(input);
  report(sum);
  Object.defineProperty(input, "left", {get: function() { calls++; return 17; }});
  report(control(input)); report(calls);
`;

async function build(propertyReadProfiling?: PropertyReadProfiling) {
  const expected = runInNewContext(script + "\noutput");
  await new Promise<void>((ready) => setImmediate(ready));
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compile(script + "\nif (output !== " + JSON.stringify(expected) + ") throw 1;", {
      backend: "wasmgc",
      target: "standalone",
      fileName: "test.js",
      allowJs: true,
      scriptGoal: true,
      sourceMap: false,
      optimize: false,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      propertyReadProfiling,
    });
    expect(result.errors.map((e) => e.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const captured = lastEmitted(spy);
    if (!captured) throw new Error("Missing module");
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod);
    (instance.exports.__module_init as () => void)();
    return { captured, instance, digest: createHash("sha256").update(result.binary).digest("hex") };
  } finally {
    spy.mockRestore();
  }
}

/** Verify the two executed branches and the physical classes returned by the sample factory. */
function measure(mod: WasmModule) {
  const comparison = mod.functions.find((fn) => fn.name === "__same_read_builtin");
  if (!comparison) throw new Error("Missing builtin identity comparison");
  comparison.body.push({
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then: [...counter(mod, "sameBuiltin"), { op: "i32.const", value: 1 }],
    else: [...counter(mod, "otherValue"), { op: "i32.const", value: 0 }],
  });
  const entries = indexPhysicalTypes(mod.types).entries;
  const layout = entries.findIndex((entry) => entry.definition.name === "$MethodReceiver");
  const observer = mod.functions.find((fn) => fn.name === "observe");
  if (layout < 0 || !observer) throw new Error("Missing receiver layout or result observer");
  const signature = entries[observer.typeIdx]!.definition;
  if (signature.kind !== "func" || signature.results.length !== 1) throw new Error("Missing observer signature");
  const tmp = signature.params.length + observer.locals.length;
  // Never widen the returned eqref to anyref while instrumenting the observer.
  observer.locals.push({ name: "observed", type: signature.results[0]! });
  const plain = counter(mod, "plainRecords"),
    promoted = counter(mod, "promotedRecords");
  const result = observer.body.findIndex((op) => op.op === "return");
  if (result < 0) throw new Error("Missing observer return");
  observer.body.splice(
    result,
    0,
    { op: "local.tee", index: tmp },
    { op: "ref.test", typeIdx: layout },
    { op: "if", blockType: { kind: "empty" }, then: promoted, else: plain },
    { op: "local.get", index: tmp },
  );
  const instance = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
  (instance.exports.__module_init as () => void)();
  return (key: string) => (instance.exports[key] as WebAssembly.Global).value;
}

it("narrows builtin comparisons and promotes a secondary receiver while keeping unrelated records plain", async () => {
  const plain = await build();
  const hits = measure(structuredClone(plain.captured));
  expect(hits("plainRecords")).toBe(128);
  expect(hits("promotedRecords")).toBe(1);
  expect(hits("sameBuiltin")).toBeGreaterThanOrEqual(2);
  expect(hits("otherValue")).toBeGreaterThanOrEqual(2);
  const profile = collectPropertyReadProfile((await build({ mode: "instrument" })).instance);
  expect(profile.moduleSha256).toBe(plain.digest);
  expect(profile.sites.some(([calls, successes]) => calls === 513 && successes === 512)).toBe(true);
  const trained = await build({ mode: "use", profile });
  expect(trained.digest).not.toBe(plain.digest);
  expect(Object.keys(trained.instance.exports)).toEqual(Object.keys(plain.instance.exports));
}, 300_000);

it("leaves a JS import boundary byte-identical", () => {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [{ kind: "externref" }], results: [{ kind: "externref" }] });
  mod.imports.push({ name: "read", module: "env", desc: { kind: "func", typeIdx: 0 } });
  mod.exports.push({ name: "read", desc: { kind: "func", index: 0 } });
  const control = emitGc(mod);
  const projected = unpackModule<typeof mod>(finalizeInternalGcProgram(mod, false));
  expect(projected).toEqual(mod);
  expect(emitGc(projected)).toEqual(control);
});
