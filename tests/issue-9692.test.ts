// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9692) A callee in parentheses: `(ops[key])(x)` keeps its receiver, and `(f)(x)` is a call of `f`.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function run(expression: string, fileName: string): Promise<number> {
  const annotation = fileName.endsWith(".ts") ? ": number" : "";
  const source = `
    const ops = { k: 5, add(x) { return x + this.k; }, held() { return this ? this.k : 1; }, none: undefined };
    const f = function (x) { return x + 1; };
    class C { v = 4; m(x${annotation}) { return this.v + x; } }
    /** @returns {number} */
    export function run()${annotation} { const key = "add"; return ${expression}; }`;
  const typed = annotation ? source.replaceAll("(x)", "(x: any)").replace("ops =", "ops: any =") : source;
  const result = await compile(typed, { fileName, allowJs: true, ir: true, target: "standalone" });
  expect(result.errors.map(({ message }) => message)).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return (instance.exports.run as () => number)();
}

describe("#9692 a callee in parentheses", () => {
  it.each([
    ["an element", "(ops[key])(3)", 8],
    ["a member with a JSDoc cast", "/** @type {(x: number) => number} */ (ops.add)(3)", 8],
    ["several pairs", "(((ops.held)))()", 5],
    ["an optional call", "(ops.held)?.() * 10 + ((ops.none)?.() ?? 1)", 51],
    ["an optional chain that ends there", "(ops?.held)()", 5],
    ["a function in a variable", "(f)(3)", 4],
    ["a comma expression, which has no receiver", "(0, f)(3)", 4],
    ["a built-in", '(Math.max)(3, 4) + ("abc".charCodeAt)(1)', 102],
  ])("%s", async (_, expression, expected) => {
    expect(await run(expression, "main.js")).toBe(expected);
  });

  it("a method of a class, in TypeScript", async () => {
    expect(await run("(new C().m)(3)", "main.ts")).toBe(7);
  });
});
