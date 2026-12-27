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
