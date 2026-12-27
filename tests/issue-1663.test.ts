// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #1663 — pure-Wasm `parseInt` / `parseFloat` in standalone / WASI mode.
 *
 * Under `--target wasi` / `--target standalone` there is no JS runtime to
 * satisfy the `env.parseInt` / `env.parseFloat` host imports, so the compiler
 * emits WasmGC-native scanners instead (see `parse-number-native.ts`). Each
 * test asserts:
 *   1. The compiled module emits ZERO `env.parseInt` / `env.parseFloat`
 *      imports (so it instantiates with an empty import object).
 *   2. The native scanner returns the spec-correct value (ECMA-262 §19.2.4/5).
 *
 * A control case proves the default (JS-host) `gc` path still emits the host
 * imports.
 *
 * `Number(string)` ToNumber coercion is NOT covered here — it routes through
 * the `__unbox_number` union helper, which does not yet parse strings in the
 * native path. Tracked as a #1663 follow-up.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const PARSE_IMPORT_RE = /^(parseInt|parseFloat)$/;

async function runStandalone(expr: string, target: "wasi" | "standalone" = "wasi"): Promise<number> {
  const src = `export function test(): number { return ${expr}; }`;
  const r = await compile(src, { fileName: "test.ts", target });
  expect(r.success, r.success ? "" : `compile error: ${r.errors?.[0]?.message}`).toBe(true);
  const mod = await WebAssembly.compile(r.binary);
  const parseImports = WebAssembly.Module.imports(mod)
    .filter((i) => PARSE_IMPORT_RE.test(i.name))
    .map((i) => `${i.module}::${i.name}`);
  expect(parseImports, "no parseInt/parseFloat host import should be emitted").toEqual([]);
  const { instance } = await instantiateOnWasi(r.binary);
  return (instance.exports as Record<string, () => number>).test();
}

describe("#1663 standalone parseInt/parseFloat — no JS host imports", () => {
  it("works under --target standalone too", async () => {
    expect(await runStandalone('parseInt("0xFF")', "standalone")).toBe(255);
    expect(await runStandalone('parseFloat("1e3")', "standalone")).toBe(1000);
  });
});

describe("#1663 default (JS-host) gc path is unchanged", () => {
  it("still emits env.parseInt / env.parseFloat host imports under gc", async () => {
    const src = `export function test(): number { return parseInt("42") + parseFloat("3.14"); }`;
    const r = await compile(src, { fileName: "test.ts" });
    expect(r.success).toBe(true);
    const mod = await WebAssembly.compile(r.binary);
    const names = WebAssembly.Module.imports(mod)
      .filter((i) => PARSE_IMPORT_RE.test(i.name))
      .map((i) => i.name)
      .sort();
    expect(names).toEqual(["parseFloat", "parseInt"]);
  });
});

describe("#1663 standalone parseInt/parseFloat — no JS host imports", () => {
  itAnswersAsNode([
    ["parseInt decimal", `export function test(): number { return parseInt("42"); }`, { test: [] }],
    ["parseInt hex prefix (auto radix)", `export function test(): number { return parseInt("0xFF"); }`, { test: [] }],
    ["parseInt explicit radix 2", `export function test(): number { return parseInt("10", 2); }`, { test: [] }],
    [
      "parseInt explicit radix 16, lowercase digits",
      `export function test(): number { return parseInt("ff", 16); }`,
      { test: [] },
    ],
    [
      "parseInt with leading whitespace, sign, trailing garbage",
      `export function test(): number { return parseInt("  -7px"); }`,
      { test: [] },
    ],
    ["parseInt leading plus", `export function test(): number { return parseInt("+5"); }`, { test: [] }],
    ["parseInt no digits → NaN", `export function test(): number { return parseInt("abc"); }`, { test: [] }],
    ["parseFloat fraction", `export function test(): number { return parseFloat("3.14"); }`, { test: [] }],
    ["parseFloat positive exponent", `export function test(): number { return parseFloat("1e3"); }`, { test: [] }],
    [
      "parseFloat signed negative exponent",
      `export function test(): number { return parseFloat("-2.5e-1"); }`,
      { test: [] },
    ],
    ["parseFloat Infinity", `export function test(): number { return parseFloat("Infinity"); }`, { test: [] }],
    ["parseFloat trailing garbage", `export function test(): number { return parseFloat("10.5px"); }`, { test: [] }],
    ["parseFloat no digits → NaN", `export function test(): number { return parseFloat("xyz"); }`, { test: [] }],
  ]);
});
