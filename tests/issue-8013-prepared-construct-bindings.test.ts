// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

async function compare(source: string, modes: readonly number[]) {
  const subject =
    source + modes.map((m) => `/** @returns {number} */ export function row${m}() { return +run(${m}); }`).join("\n");
  const driver =
    `import {${modes.map((m) => "row" + m).join(",")}} from "./subject.mjs";\n` +
    modes.map((m) => `export function case${m}(): number { return +row${m}(); }`).join("\n");
  const result = await compileMultiAfterRpc({ "subject.mjs": subject, "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    sourceMap: false,
    optimize: false,
    emitWat: true,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const compiled = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  const native = await import("data:text/javascript;base64," + Buffer.from(subject).toString("base64"));
  const wasm = new WebAssembly.Instance(compiled).exports;
  (wasm.__module_init as () => void)();
  for (const mode of modes) {
    expect((wasm["case" + mode] as () => number)(), "mode " + mode).toBe(native["row" + mode]());
  }
  return result.wat!;
}

it("guards the saved constructor and reads its current prototype after the arguments", async () => {
  const wat = await compare(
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
  expect(guard).toBeDefined();
  expect(calls(guard!)).toContain("__call_fn_method_2");
  expect(calls("shadow").some(guarded)).toBe(true);
  expect(calls("shadow")).toContain("__call_fn_method_2");
  expect(calls("shadow")).not.toContain(guard);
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
    const wat = await compare(source, [0, 1]);
    expect(watCallTargets(wat, watFunction(wat, "run"))).toContain("__call_fn_method_1");
    expect(wat).not.toContain("__guarded_method_");
  },
  60_000,
);
