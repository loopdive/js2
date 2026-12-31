// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9666) The defaults and computed keys inside a parameter's pattern read the variables of the enclosing function.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function run(body: string): Promise<number> {
  const source = `/** @returns {number} */ export function run() {\n${body}\n}`;
  const result = await compile(source, { fileName: "main.js", allowJs: true, ir: true, target: "standalone" });
  expect(result.errors.map(({ message }) => message)).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return (instance.exports.run as () => number)();
}

describe("#9666 closures whose parameter patterns read outer variables", () => {
  it.each([
    ["an arrow function", "const d = 2; const f = ({ b = d }) => b; return f({});", 2],
    [
      "a function with a default for the whole pattern",
      "const d = 2; function f({ b = d } = {}) { return b; } return f();",
      2,
    ],
    ["an array pattern", "const d = 2; const f = ([b = d]) => b; return f([]);", 2],
    ["a computed key", 'const k = "b"; const f = ({ [k]: c }) => c; return f({ b: 3 });', 3],
    ["a method", "const d = 7; class A { m({ b = d }) { return b; } } return new A().m({});", 7],
    ["a constructor", "const d = 8; class A { constructor({ b = d } = {}) { this.q = b; } } return new A().q;", 8],
    ["a function two levels down", "const d = 4; const f = () => ({ b = d }) => b; return f()({});", 4],
    [
      "a loop variable",
      "const fs = []; for (let i = 0; i < 3; i++) fs.push(({ b = i }) => b); return fs[0]({}) + fs[2]({});",
      2,
    ],
  ])("%s", async (_, body, expected) => {
    expect(await run(body)).toBe(expected);
  });

  it("shares a variable that either side writes", async () => {
    expect(await run("let n = 1; const f = ({ b = n++ }) => b; f({}); n += 5; return f({}) * 10 + n;")).toBe(78);
  });

  it.each([
    ["a pattern's default", "const o = { q: 4, m() { return (({ b = this.q }) => b)({}); } }; return o.m();"],
    ["a method's own pattern", "const o = { q: 4, m({ b = this.q }) { return b; } }; return o.m({});"],
    ["a function in a default", "const o = { q: 4, m({ b = () => this.q }) { return b(); } }; return o.m({});"],
    ["a private field", "class A { #p = 4; m({ b = this.#p } = {}) { return b; } } return new A().m();"],
  ])("reads the receiver in %s", async (_, body) => {
    expect(await run(body)).toBe(4);
  });

  it.each([
    ["a parameter", "const f = ({ x: b }) => b;"],
    ["a method's parameter", "class A { m({ x: b }) { return b; } } const f = (o) => new A().m(o);"],
    ["a declaration", "const f = (o) => { const { x: b } = o; return b; };"],
  ])("does not take the renamed key in %s for a variable that is written", async (_, closure) => {
    expect(await run(`let x = 0; ${closure} x = 5; return f({ x: 3 }) + x;`)).toBe(8);
  });

  it("does not take a renamed key or an earlier element for the outer variable", async () => {
    expect(
      await run(
        "function x() { return 1; } const a = 1; const f = ({ x: b, a, c = a }) => b + c; return f({ x: 3, a: 5 }) + x();",
      ),
    ).toBe(9);
  });
});
