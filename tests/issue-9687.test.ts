// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9687) A `var` that its own initializer reads, and a `var` of an inner function with the name of a captured variable.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function run(body: string): Promise<number> {
  const source = `/** @returns {number} */ export function run() {\n${body}\n}`;
  const result = await compile(source, { fileName: "main.js", allowJs: true, ir: true, target: "standalone" });
  expect(result.errors.map(({ message }) => message)).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return (instance.exports.run as () => number)();
}

describe("#9687 a var that its own initializer reads", () => {
  it.each([
    ["starts as undefined", 'var s = s || []; s.push("a"); return s.length;', 1],
    ["in a comma list", "var a = 2, b = b === undefined ? a : 0; return b;", 2],
    ["in a pattern", "var { a } = a || { a: 4 }; return a;", 4],
    [
      "keeps a parameter's value",
      "const f = (o) => { var o = o || { v: 1 }; return o.v; }; return f({ v: 6 }) + f();",
      7,
    ],
    [
      "keeps the value of the round before",
      "var n = 0; for (var i = 0; i < 3; i++) { var t = (t || 0) + 1; n = t; } return n;",
      3,
    ],
  ])("%s", async (_, body, expected) => {
    expect(await run(body)).toBe(expected);
  });
});

describe("#9687 a var of an inner function", () => {
  const inner = "const p = function () { var x = 1; return x; };";
  it.each([
    [
      "beside a closure that reads",
      `let x = 3; const f = () => x; const g = () => { ${inner} return p(); }; return f() * 10 + g();`,
      31,
    ],
    [
      "below a parameter of the name",
      `let x = 3; const f = () => x; const g = (x) => { ${inner} return p() + x; }; return f() * 10 + g(4);`,
      35,
    ],
    [
      "in the wrapper of a bundle",
      `const o = { v: 0 };
       const load = (x) => {
         (function (g, factory) { factory(x); })(null, function (x) { ${inner} x.v = p() + 4; });
         return x.v;
       };
       return load(o);`,
      5,
    ],
    [
      "does not hide a write that counts",
      `let x = 3; const f = () => x; const g = () => { ${inner} x += p(); }; g(); return f();`,
      4,
    ],
    ["does not hide a repeated var", `var x = 3; const f = () => x; ${inner} var x = p() + 7; return f();`, 8],
  ])("%s", async (_, body, expected) => {
    expect(await run(body)).toBe(expected);
  });
});
