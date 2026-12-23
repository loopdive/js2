// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compile } from "../src/index.js";

// #8260: a call site's argument type is a fact about a parameter's INCOMING
// value only. A parameter the body writes must not keep it (`f(1)` with
// `x = "s"` in the body read `x` as a number). Each program is compared with
// JavaScript on the ordinary pipeline, `--target standalone`.
const programs: Record<string, string> = {
  control: `function f(x) { return x + 1; } export function test() { return f(1) === 2 ? 1 : 0; }`,
  "written param returned": `function f(x) { x = "s"; return x; } export function test() { return typeof f(1) === "string" ? 1 : 0; }`,
  "written param in +": `function f(x) { x = "s"; return x + 1; } export function test() { return f(1) === "s1" ? 1 : 0; }`,
  "written param forwarded": `function g(y) { return y; } function f(x) { x = "s"; return g(x); } export function test() { return typeof f(1) === "string" ? 1 : 0; }`,
  "written constructor param stored": `var A = function A(n) { n = "s"; this.x = n; }; var a = new A(1); export function test() { return typeof a.x === "string" ? 1 : 0; }`,
  "write to a shadowing nested param": `function f(x) { function g(x) { x = "s"; return x; } return x + g(2).length; } export function test() { return f(1) === 2 ? 1 : 0; }`,
  "numeric rewrite stays numeric": `function f(x) { x = x * 2; return x + 1; } export function test() { return f(3) === 7 ? 1 : 0; }`,
};

function runInJs(source: string): unknown {
  return runInNewContext(`${source.replace(/\bexport /g, "")}; test();`);
}

async function runInWasm(source: string): Promise<unknown> {
  const result = await compile(source, {
    fileName: "t.mjs",
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
  });
  expect(result.success).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return (instance.exports.test as () => unknown)();
}

for (const [name, source] of Object.entries(programs)) {
  it(`${name} agrees with JavaScript`, async () => {
    expect(runInJs(source)).toBe(1);
    expect(await runInWasm(source)).toBe(1);
  }, 60000);
}
