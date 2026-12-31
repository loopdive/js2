// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7104 — functions without a `return` value, and functions of which only some paths return one, answer `undefined`.
import { wrapCompiledExports } from "../src/runtime.js";
import { afterEach, describe, expect, it } from "vitest";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { compile } from "../src/index.js";

afterEach(yieldToRpc);

const SOURCE = `
function throwsOnly() { throw "boom"; }
function empty() { }
function bareReturn() { return; }
function guardReturn(a) { if (a) { return 1; } }
function fallsThrough(a) { if (a) { a = 1; } }
export function run(a) {
  var r = guardReturn(a);
  if (r === undefined) { return -1; }
  return r;
}
export function isUndefinedEmpty() { return empty() === undefined; }
export function isUndefinedBare() { return bareReturn() === undefined; }
export function isUndefinedFall() { return fallsThrough(1) === undefined; }
export function mayThrow(a) { if (a) { throwsOnly(); } return 7; }
function isPrimitive(value) { return !value || (typeof value !== 'object' && typeof value !== 'function'); }
// Dynamic (unknown-typed) arguments, as the test262 harness passes them: a
// concrete-typed caller would type the parameter f64/string (or a union).
export function primOf(v) { return isPrimitive(v) ? 1 : 0; }
export function inf() { return Infinity; }
export function nanIsNotSelf() { return NaN !== NaN; }
`;

async function build() {
  const result = await compile(SOURCE, {
    allowJs: true,
    skipSemanticDiagnostics: true,
    fileName: "issue-7104.mjs",
    target: "standalone",
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
}

describe("#7104 undefined from functions", () => {
  it("a function without a `return` value answers undefined", async () => {
    const result = await build();
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    const init = wrapCompiledExports(result, instance).__module_init as (() => void) | undefined;
    if (typeof init === "function") init();
    const exports = wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => unknown>;
    expect(exports.run!(1)).toBe(1);
    expect(exports.run!(0)).toBe(-1);
    expect(exports.isUndefinedEmpty!()).toBe(1);
    expect(exports.isUndefinedBare!()).toBe(1);
    expect(exports.isUndefinedFall!()).toBe(1);
    expect(exports.mayThrow!(0)).toBe(7);
    expect(() => exports.mayThrow!(1)).toThrow();
    expect(exports.inf!()).toBe(Infinity);
    expect(exports.nanIsNotSelf!()).toBe(1);
  });
});
