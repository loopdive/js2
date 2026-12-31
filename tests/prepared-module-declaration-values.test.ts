// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const options = () => ({
  ...runnerOptions(),
  fileName: "entry.mjs",
  scriptGoal: false,
  inferModuleStrictArguments: true,
});

it("hoists one function object for the module binding, including a shorthand read and a receiver", async () => {
  const source = `export {};
    (function (holder) {
      if (holder.getLineInfo !== getLineInfo || holder.getLineInfo(3) !== 7) throw 1;
      getLineInfo = function (n) { return n * 2; };
      if (getLineInfo(3) !== 6 || holder.getLineInfo(3) !== 7) throw 2;
    })({ getLineInfo, offset: 4 });
    function getLineInfo(n) { return this.offset + n; }`;
  await expect(runPrepared(source, options())).resolves.toBe("returned");
}, 240_000);

it("uses the source identity for equal-span function bindings of two dependencies", async () => {
  await yieldToRpc();
  const leaf = (n: number) => `function line() { return ${n}; } if (line() !== ${n}) throw 1; export { line };`;
  const result = await compileMulti(
    {
      "a.mjs": leaf(3),
      "b.mjs": leaf(7),
      "entry.mjs": `import { line as a } from "./a.mjs";
        import { line as b } from "./b.mjs";
        (function (table) {
          if (table.a !== a || table.b !== b || table.a === table.b) throw 2;
          if (table.a() !== 3 || table.b() !== 7) throw 3;
        })({ a, b });`,
    },
    "entry.mjs",
    options(),
  );
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  const init = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
  expect(typeof init).toBe("function");
  expect(init).not.toThrow();
}, 240_000);

it("gives a module of a cycle the function of the other one", async () => {
  const result = await compileMulti(
    {
      "a.mjs": `import "./b.mjs"; function line() { return 7; } export { line };`,
      "b.mjs": `import { line } from "./a.mjs"; (function(o) { if (o.line() !== 7) throw 1; })({ line });`,
    },
    "b.mjs",
    options(),
  );
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(instantiatePreparedArtifact(result).instance.exports.__module_init as () => void).not.toThrow();
});

it("reads the live imported function after reassignment and preserves an earlier reference", async () => {
  const result = await compileMulti(
    {
      "leaf.mjs": `export function f(){ return 1; } export function replace(){ f = function(){ return 2; }; }
      (function(o){ if (o.f() !== 1) throw 1; })({ f });`,
      "entry.mjs": `import { f, replace } from "./leaf.mjs";
      (function(original){ replace(); if (f === original || f() !== 2 || original() !== 1) throw 2; })(f);`,
    },
    "entry.mjs",
    options(),
  );
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const init = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
  expect(init).not.toThrow();
}, 240_000);

it("calls an imported function by its name and as a value", async () => {
  const result = await compileMulti(
    {
      "leaf.ts": "export function plus(x: number): number { return x + 1; }",
      "entry.ts": `import { plus } from "./leaf";
      export function direct(x: number): number { return plus(x); }
      export function asValue(x: number): number { const alias = plus; return alias(x); }`,
    },
    "entry.ts",
    { ...options(), fileName: "entry.ts" },
  );
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const exports = instantiatePreparedArtifact(result).instance.exports;
  (exports.__module_init as () => void)();
  expect((exports.direct as (x: number) => number)(3)).toBe(4);
  expect((exports.asValue as (x: number) => number)(3)).toBe(4);
}, 240_000);

it("handles an anonymous default declaration read through a self-import", async () => {
  const result = await compileMulti(
    {
      "entry.mjs": `if (f() !== 23 || f.name !== "default") throw 1;
        import f from "./entry.mjs"; export default function () { return 23; }`,
    },
    "entry.mjs",
    options(),
  );
  if (result.success) {
    const init = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
    expect(init).not.toThrow();
  } else {
    expect(result.errors).toContainEqual(expect.objectContaining({ code: "type-resolution-unsupported" }));
  }
});
