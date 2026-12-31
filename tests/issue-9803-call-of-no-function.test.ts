// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9803 — a program that creates no function value still throws the TypeError of a call of something that is none.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const caught = (code: string) =>
  `export function test(): number { ${code} catch (e) { return e instanceof TypeError ? 2 : 1; } return 0; }`;

const ROWS: readonly (readonly [string, string])[] = [
  ["a method that holds a number", caught("const o: any = { k: 1 }; try { o.k(); }")],
  ["a missing method, with arguments", caught("const o: any = {}; try { o.k(1, 2); }")],
  ["a value called by its name", caught("const x: any = [1][0]; try { x(); }")],
  [
    "the arguments, evaluated before the error",
    "export function test(): number { const o: any = { k: 1 }; let n = 0; try { o.k((n = 2)); } catch { return n; } return 0; }",
  ],
];

describe.each(["standalone", "linear"] as const)("#9803 a call without a function on %s", (target) => {
  it.each(ROWS)("%s", async (_, source) => {
    const result = await compile(source, { fileName: "test.ts", target, ir: true });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    const exports = instance.exports as { __module_init?(): void; test(): number };
    exports.__module_init?.();
    expect(exports.test()).toBe(2);
  });
});
