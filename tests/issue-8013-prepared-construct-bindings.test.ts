// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, onTestFinished, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";
import { lastEmitted } from "./helpers/emitted-module.js";

function instantiate(binary: Uint8Array) {
  const compiled = new WebAssembly.Module(Uint8Array.from(binary));
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  const wasm = new WebAssembly.Instance(compiled).exports;
  (wasm.__module_init as () => void)();
  return wasm;
}

async function compare(source: string, modes: readonly number[]) {
  const emission = vi.spyOn(emitter, "emitBinary");
  onTestFinished(() => emission.mockRestore());
  const subject =
    source + modes.map((m) => `/** @returns {number} */ export function row${m}() { return +run(${m}); }`).join("\n");
  const driver =
    `import {${modes.map((m) => "row" + m).join(",")}} from "./subject.mjs";\n` +
    modes.map((m) => `export function case${m}(): number { return +row${m}(); }`).join("\n");
  const result = await compileMultiAfterRpc({ "subject.mjs": subject, "driver.ts": driver }, "driver.ts", {
    ...preparedOptions(),
    deferTopLevelInit: true,
    emitWat: true,
    skipSemanticDiagnostics: true,
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const native = await import("data:text/javascript;base64," + Buffer.from(subject).toString("base64"));
  const check = (wasm: WebAssembly.Exports, mode: number) =>
    expect((wasm["case" + mode] as () => number)(), "mode " + mode).toBe(native["row" + mode]());
  const wasm = instantiate(result.binary);
  for (const mode of modes) check(wasm, mode);
  const countEntries = (...names: string[]) => {
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing Wasm emission");
    const mod = structuredClone(captured);
    for (const name of names) {
      const fn = mod.functions.find((f) => (name.startsWith(":") ? f.name?.endsWith(name) : f.name === name));
      if (!fn) throw new Error("Missing entry " + name);
      fn.body.unshift(...counter(mod, name));
    }
    const wasm = instantiate(emitter.emitBinary(mod));
    const count = (name: string) => (wasm[name] as WebAssembly.Global).value as number;
    return (mode: number) => {
      const before = names.map(count);
      check(wasm, mode);
      return names.map((name, i) => count(name) - before[i]!);
    };
  };
  return { wat: result.wat!, countEntries };
}

it("guards the saved constructor and reads its current prototype after the arguments", async () => {
  const { wat, countEntries } = await compare(
    `
    var effects = 0;
    var F = function(value, rest) {
      effects++;
      this.value = +value + arguments.length * 100 + (rest === undefined ? 10 : +rest);
      if (value === 7) return {value: 707, mark: 7};
      if (value === 8) return 808;
    };
    var original = F;
    var Other = function(value, rest) { effects++; this.value = +value + 500; };
    function replace() { effects += 10; F = Other; original.prototype = {mark: 4}; return 6; }
    // Give Other its own tag at the same arity. The shadowed F still needs dynamic dispatch.
    function shadow(F) { return +new Other(1, 0).value * 1000 + +new F(3, 5).value; }
    function run(mode) {
      effects = 0;
      F = original;
      F.prototype = {mark: 2};
      Other.prototype = {mark: 9};
      if (mode === 1) F = Other;
      if (mode === 3) return shadow(Other);
      if (mode === 4) {
        F = 42;
        try { new F(++effects); } catch (e) { return e instanceof TypeError ? effects : -2; }
        return -1;
      }
      var current = new F(mode === 2 ? replace() : mode, 3);
      var next = new F(4);
      return effects * 100000000 + +current.mark * 1000000 + +current.value * 1000 + +next.value;
    }
  `,
    [0, 1, 2, 3, 4, 7, 8],
  );
  const calls = (name: string) => watCallTargets(wat, watFunction(wat, name));
  const guarded = (name: string) => /^__guarded_method_\d+_2$/.test(name);
  const guard = calls("run").find(guarded);
  if (!guard) throw new Error("Missing two-argument constructor guard");
  const dispatcher = "__call_fn_method_2";
  expect(calls(guard)).toContain(dispatcher);
  expect(calls("shadow").some(guarded)).toBe(true);
  // (#8585) The shadowed F is constructed by the shared `new`, which dispatches.
  const sharedConstruct = "__construct:2";
  expect(calls("shadow")).toContain(sharedConstruct);
  expect(calls(sharedConstruct)).toContain(dispatcher);
  expect(calls("shadow")).not.toContain(guard);

  // Count only the two-argument construction. The subsequent new F(4) has its own dispatcher.
  const counts = countEntries(guard, dispatcher);
  // Original, replaced, restored, then replaced during argument evaluation after F was saved.
  for (const mode of [0, 1, 0, 2]) expect(counts(mode), "mode " + mode).toEqual([1, mode === 1 ? 1 : 0]);
}, 60_000);

it("guards the saved target of Function.prototype.call and respects a replaced method", async () => {
  const { wat, countEntries } = await compare(
    `
    var effects = 0;
    var F = function(x, rest) {
      effects++;
      this.value = +this.base + +x + arguments.length * 100 + (rest === undefined ? 10 : 0);
      return this.value;
    };
    var original = F;
    var Other = function(x, rest) { effects++; return +this.base + +x + 500; };
    function replacement(receiver, x) { effects++; return this === original ? +receiver.base + +x + 700 : -1; }
    function change() { effects += 10; F = Other; original.call = replacement; return 6; }
    function run(mode) {
      effects = 0;
      F = original;
      delete F.call;
      if (mode === 1) F = Other;
      if (mode === 3) F.call = replacement;
      var receiver = {base: 31};
      var result = F.call(receiver, mode === 2 ? change() : 5);
      return effects * 10000 + +result;
    }
  `,
    [0, 1, 2, 3],
  );
  const guard = watCallTargets(wat, watFunction(wat, "run")).find((name) => /^__guarded_method_\d+_1$/.test(name));
  if (!guard) throw new Error("Missing forwarded call guard");
  // Forwarding passes one argument. A user-defined call method gets both original arguments.
  const counts = countEntries(guard, "__call_fn_method_1", "__call_fn_method_2");
  expect(counts(0)).toEqual([1, 0, 0]);
  expect(counts(1)).toEqual([1, 1, 0]);
  expect(counts(2)).toEqual([1, 0, 0]);
  expect(counts(3)).toEqual([0, 0, 1]);
  expect(counts(0)).toEqual([1, 0, 0]);
}, 60_000);

it("reads live source function data directly and resumes the original Get for accessors", async () => {
  const { countEntries } = await compare(
    `
      var F = function() {}, G = function() {}, seen = 0, throws = false;
      var parent = F.call, prototype = F.prototype;
      Object.defineProperty(G, "call", { configurable: true, get: function() {
        seen++;
        if (this !== G) throw 5;
        if (throws) throw 7;
        return parent;
      }});
      function run(mode) {
        if (mode === 0) return F.prototype === prototype ? 11 : -1;
        if (mode === 1) return F.call === parent ? 22 : -2;
        if (mode === 2 || mode === 3) {
          seen = 0; throws = mode === 3;
          try { return G.call === parent ? 33 + seen : -3; }
          catch (e) { return +e + seen * 10; }
        }
        F.prototype = null;
        var isNull = F.prototype === null;
        F.prototype = prototype;
        return isNull ? 44 : -4;
      }
    `,
    [0, 1, 2, 3, 4],
  );
  const reads = countEntries(":builtins:lookup");
  // A displaced hint may need to warm up, but a getter must always use the general lookup.
  for (const mode of [0, 1]) {
    reads(mode);
    expect(reads(mode)).toEqual([0]);
  }
  expect(reads(2)).toEqual([1]);
  expect(reads(3)).toEqual([1]);
  expect(reads(4)).toEqual([0]);
}, 60_000);

it.each([
  [
    "new.target",
    `
    var F = function(v) { this.value = new.target === F ? +v + 20 : 100; };
    function run(mode) {
      var instance = new F(mode);
      var other = {};
      F.call(other, mode);
      return +instance.value * 1000 + +other.value;
    }
  `,
  ],
  [
    "multiple closure origins",
    `
    var F = function(v) { this.value = +v + 10; };
    function run(mode) {
      if (mode) F = function(v) { this.value = +v + 20; };
      return +new F(mode).value;
    }
  `,
  ],
])(
  "keeps dynamic construction with %s",
  async (_, source) => {
    const { wat } = await compare(source, [0, 1]);
    expect(watCallTargets(wat, watFunction(wat, "run"))).toContain("__call_fn_method_1");
    expect(wat).not.toContain("__guarded_method_");
  },
  60_000,
);
