// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compileMulti, type CompileOptions } from "../src/index.js";

import { compileOnIrPath, type IrPathProgram } from "../src/ir-option/compile.js";

// This repository sets a legacy default for its tests. Exercise the package default here.
beforeAll(() => {
  vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

type Files = Record<string, string>;
const tsBody = "export function f(): number { return 11; }";
const jsBody = "export function f() { return 22; }";
const reverse = (files: Files) => Object.fromEntries(Object.entries(files).reverse());

async function run(files: Files, entry: string, options: CompileOptions, resolutions?: IrPathProgram["resolutions"]) {
  const settings = { sourceMap: true, ...options };
  const result = resolutions
    ? await compileOnIrPath({ files, entry, resolutions }, settings)
    : await compileMulti(files, entry, settings);
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
  const { f, __module_init } = instance.exports as Record<string, () => number>;
  __module_init?.();
  const map = JSON.parse(result.sourceMap!);
  for (const [i, file] of map.sources.entries()) expect(map.sourcesContent[i]).toBe(files[file]);
  return { value: f!(), sources: map.sources };
}

describe.each(["standalone", "linear"] as const)("source identity on %s", (target) => {
  it.each([
    ["ts", "js"],
    ["tsx", "js"],
    ["mts", "mjs"],
  ])(
    "keeps .%s and .%s distinct",
    async (typed, plain) => {
      const t = "entry." + typed,
        j = "entry." + plain;
      const pair = { [t]: tsBody, [j]: jsBody };
      for (const files of [pair, reverse(pair)]) {
        expect((await run(files, t, { target })).value).toBe(11);
        expect((await run(files, j, { target, ir: true })).value).toBe(22);
        const both = `import { f as a } from "./${t}"; import { f as b } from "./${j}"; export function f() { return a()*100+b(); }`;
        const result = await run({ ...files, "both.ts": both }, "both.ts", { target });
        expect(result.value).toBe(1122);
        expect(result.sources).toEqual(expect.arrayContaining([t, j]));
      }
    },
    120_000,
  );

  it.each([
    [
      "a returned predicate call",
      `
      const modules = {};
      let calls = 0;
      function load() { return (format, args) => format === args[0]; }
      modules.sample = {factory: function (module, exports, require) {
        const predicate = require("filter");
        const wrap = () => {
          const next = function(format, ...args) {
            if (predicate(format, args)) calls++;
          };
          return next;
        };
        return wrap();
      }};
      export function f(): number {
        const callback = modules.sample.factory({}, {}, load);
        callback("ok", "ok");
        return calls;
      }`,
    ],
    [
      "a method called through a captured binding",
      `
      const registry = {};
      let calls = 0;
      function invoke(fn) { fn(); }
      function load() { return { tick() { calls += 1; } }; }
      registry["test"] = {factory: function(module, exports, require) {
        "use strict";
        var imported = require("module");
        invoke(() => { invoke(() => { (0, imported.tick)(); }); });
      }};
      export function f(): number {
        registry["test"].factory({}, {}, load);
        return calls;
      }`,
    ],
  ])("retains %s with or without an empty resolution table", async (_label, source) => {
    for (const resolutions of [{}, undefined]) {
      const result = await run(
        { "bundle.ts": source },
        "bundle.ts",
        { target, allowJs: true, skipSemanticDiagnostics: true },
        resolutions,
      );
      expect(result.value).toBe(1);
      expect(result.sources).toContain("bundle.ts");
    }
  });

  it("keeps synthetic Node imports connected when a bundle becomes JavaScript", async () => {
    const source = `
      import { basename } from "node:path";
      const table = {};
      function load() { return { value: 7 }; }
      table.main = function(module, exports, require) {
        const captured = require("module");
        return () => () => captured.value;
      };
      export function f(): number {
        if (basename("dir/a") !== "a") return -1;
        return table.main({}, {}, load)()();
      }`;
    const result = await run(
      { "./bundle.ts": source },
      "./bundle.ts",
      { target, allowJs: true, skipSemanticDiagnostics: true },
      {},
    );
    expect(result.value).toBe(7);
    expect(result.sources).toContain("./bundle.ts");
  }, 120_000);

  it("keeps the original name when projecting a file with no text edits", async () => {
    // A constant return can be folded away, leaving no instructions to map.
    const files = { "plain.ts": "let n = 6; export function f() { return ++n; }" };
    for (const resolutions of [{}, undefined]) {
      const result = await run(files, "plain.ts", { target }, resolutions);
      expect(result.value).toBe(7);
      expect(result.sources).toContain("plain.ts");
    }
  });

  it("preserves a user alias even when its destination looks like a Node module", async () => {
    const targetFile = "<node-module path>.js";
    const files = {
      "entry.ts": `
        import { value as self } from "./entry.ts";
        import { value as other } from "./entry.js";
        export const value = 1;
        export function f(): number { return self * 10 + other; }`,
      [targetFile]: "export const value = 2;",
    };
    const resolutions = { "entry.ts": { "./entry.js": targetFile } };
    expect((await run(files, "entry.ts", { target }, resolutions)).value).toBe(12);
  });

  it("allows unrelated files with equal basenames", async () => {
    const files = { "a/item.ts": tsBody, "b/item.js": jsBody };
    expect((await run(files, "a/item.ts", { target })).value).toBe(11);
  });

  it("uses the original resolution edges for live bindings", async () => {
    const files = {
      "main.ts":
        'import {n,inc} from "./a.ts"; import {n as other} from "./a.js"; export function f(){inc(); return n*100+other;}',
      "left.ts": "export let n: number = 10; export function inc(){ n++; }",
      "right.js": "export let n = 22;",
    };
    const projectResolutions = { "main.ts": { "./a.ts": "left.ts", "./a.js": "right.js" } };
    expect((await run(files, "main.ts", { target }, projectResolutions)).value).toBe(1122);
  });

  it.each(["ts", "js"])("preserves fallback edges with a partial .%s mapping", async (extension) => {
    const mapped = "./a." + extension;
    const fallback = extension === "ts" ? "a.js" : "a.ts";
    const files = {
      "main.ts": `import {f as x} from "${mapped}"; import {f as y} from "./${fallback}"; export function f(){return x()*100+y();}`,
      "left.ts": tsBody,
      [fallback]: jsBody,
    };
    expect((await run(files, "main.ts", { target }, { "main.ts": { [mapped]: "left.ts" } })).value).toBe(1122);
  });

  it("refuses ambiguous normalized input before selecting a body", async () => {
    const files = { "folder/../entry.ts": tsBody, "entry.ts": jsBody };
    for (const inputs of [files, reverse(files)]) {
      const result = await compileMulti(inputs, "entry.ts", { target });
      expect(result.success).toBe(false);
      expect(result.binary?.length ?? 0).toBe(0);
      expect(result.errors[0]?.message).toContain("'entry.ts' and 'folder/../entry.ts'");
    }
  });
});
