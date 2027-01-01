// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { DESCRIPTOR_WORD } from "../src/shared/contracts/descriptor-word.js";
import {
  type BuiltinFunctionRuntime,
  builtinFunctionFixture,
  completeBuiltinFunctionFixture,
} from "./helpers/native-builtin-functions.js";

afterEach(() => vi.restoreAllMocks());

const access = `
  function read(o, key) { return o[key]; }
  function write(o, key, value) { o[key] = value; }
`;

const calls = (mod: WasmModule, op: Instr | undefined, suffix: string) =>
  op?.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)]?.name?.endsWith(suffix);

// Count the two arms of the storage decision itself, not unrelated ordinary searches.
function observe(mod: WasmModule) {
  const names: string[] = [];
  for (const [site, suffix] of [
    ["read", ":builtins:lookup"],
    ["write", ":source-objects:js.object.set"],
  ] as const) {
    const fn = mod.functions.find((f) => f.name?.endsWith(suffix));
    if (!fn) throw new Error("Missing " + suffix);
    const kernel = "kernel_" + site;
    names.push(site, kernel);
    const direct = counter(mod, site);
    const checked = counter(mod, kernel);
    walkInstructionDag(fn.body, (op) => {
      if (
        op.op !== "if" ||
        !calls(mod, op.then.at(-1), ":builtins:findOwn") ||
        !calls(mod, op.else?.at(-1), "__ordinary_object_findOwn")
      )
        return;
      op.else!.unshift(...direct);
      op.then.unshift(...checked);
    });
  }
  const count = runObserved(mod);
  for (const name of names) expect(count(name), name).toBeGreaterThan(0);
}

function runObserved(mod: WasmModule) {
  const exports = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)))).exports;
  (exports.__module_init as () => void)();
  return (name: string) => (exports[name] as WebAssembly.Global).value as number;
}

it("reuses ordinary storage while preserving virtual indices, closure properties and setter receivers", async () => {
  const emission = vi.spyOn(emitter, "emitBinary");
  await agreesWithNode(
    access +
      `
    var s = new String("xyz"), o = {}, out = "", calls = 0;
    function fun() {}
    String.prototype[0] = "shadow";
    write(o, "0", 48); write(s, "0", "wrong"); write(s, "extra", 3);
    out += read(o, "0") + "/" + read(s, "0") + "/" + read(s, "extra");
    delete o[0]; out += "/" + read(o, "0") + "/" + read(s, "length");
    write(fun, "a", 9); write(o, "a", 5); out += "/" + read(fun, "a") + "/" + read(o, "a");
    delete fun.a;
    Object.defineProperty(Object.prototype, "a", {configurable:true, set:function(v){calls++; this.b = v;}});
    write(fun, "a", 7); write(o, "a", 4);
    out += "/" + read(fun, "b") + "/" + read(o, "a") + "/" + calls;
  `,
    false,
    runnerOptions(),
    freshRealmOut,
  );
  const mod = lastEmitted(emission);
  if (!mod) throw new Error("Missing Wasm emission");
  expect(mod.imports).toEqual([]);
  observe(structuredClone(mod));
}, 180_000);

it(
  "reads the RegExp method behind a changed Object.prototype",
  () =>
    agreesWithNode(
      access +
        'Object.prototype.compile = 9; var s = new String("x"); var out = typeof read(/a/, "compile") + read(s, "compile");',
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180_000,
);

it("keeps an own getter returning undefined distinct from a miss on the next read", async () => {
  await agreesWithNode(
    access +
      `
    var key = Symbol.hasInstance, calls = 0;
    Object.defineProperty(Promise, key, {
      configurable: true,
      get: function() {
        calls += this === Promise ? 1 : 10;
        delete Promise[key];
        return undefined;
      }
    });
    var out = [typeof read(Promise, key), typeof read(Promise, key), calls, read(new String("ab"), "1")].join("|");
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("reads a built-in function's own and inherited symbols without resolving each bag again", async () => {
  const reads = 100;
  const emission = vi.spyOn(emitter, "emitBinary");
  await agreesWithNode(
    access +
      `
    var key = Symbol("probe"), fn = Function.prototype, parent = Object.prototype;
    var sum = 0, calls = 0;
    Object.defineProperty(fn, key, { configurable: true, value: 3 });
    Object.defineProperty(parent, key, {
      configurable: true,
      get: function() { calls++; return this === fn ? 7 : -1; }
    });
    Object.defineProperty(Array.isArray, key, { configurable: true, value: 11 });
    for (var k = 0; k < ${reads}; k++) sum += read(Array.isArray, key);
    for (var i = 0; i < ${reads}; i++) sum += read(fn, key);
    delete fn[key];
    for (var j = 0; j < ${reads}; j++) sum += read(fn, key);
    delete parent[key];
    var out = sum + ":" + calls + ":" + typeof read(fn, key);
  `,
    false,
    runnerOptions(),
    freshRealmOut,
  );
  // Count non-ordinary probes and their fallbacks in the loop. Getters can also call findOwn elsewhere.
  const mod = structuredClone(lastEmitted(emission)!);
  const lookup = mod.functions.find((f) => f.name?.endsWith(":builtins:lookup"));
  if (!lookup) throw new Error("Missing lookup");
  const probe = counter(mod, "probe");
  const fallback = counter(mod, "fallback");
  let sites = 0;
  walkInstructionDag(lookup.body, (op) => {
    if (op.op !== "if" || !op.else) return;
    const i = op.else.findIndex((call) => calls(mod, call, ":builtins:findOwn"));
    if (i < 0) return;
    sites++;
    op.else.splice(i, 0, ...fallback);
    op.else.unshift(...probe);
  });
  expect(sites).toBe(1);
  const count = runObserved(mod);
  expect(count("probe")).toBeGreaterThanOrEqual(3 * reads);
  expect(count("fallback")).toBeLessThan(reads);
}, 180_000);

it("reads the current parent after detaching and restoring Function.prototype", () => {
  const f = builtinFunctionFixture();
  completeBuiltinFunctionFixture(f);
  const { entries, functions } = f.kernel!;
  const slots = {
    functionPrototype: entries[0]!.getter,
    initialName: functions.initialName,
    getPrototypeOf: functions.getPrototypeOf,
    setPrototypeOf: functions.setPrototypeOf,
    defineData: functions.defineData,
    has: functions.has,
  };
  for (const [name, slot] of Object.entries(slots)) f.tx.defineExport("test:" + name, name, slot);
  f.tx.seal();
  const wasm = new WebAssembly.Module(emitter.emitBinary(f.module) as BufferSource);
  const api = new WebAssembly.Instance(wasm).exports as unknown as Pick<BuiltinFunctionRuntime, keyof typeof slots>;
  const fn = api.functionPrototype();
  const parent = api.getPrototypeOf(fn);
  const key = api.initialName(fn);
  api.defineData(parent, key, fn, DESCRIPTOR_WORD.hasValue);
  expect(api.has(fn, key)).toBe(1);
  expect(api.setPrototypeOf(fn, null)).toBe(1);
  expect(api.has(fn, key)).toBe(0);
  expect(api.setPrototypeOf(fn, parent)).toBe(1);
  expect(api.has(fn, key)).toBe(1);
});
