// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10699: a pattern in the head of a `for-of` reads structs, and one such loop leaves the program its structs. */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, checkLiterals, POINT } from "./helpers/sealed-programs.js";

const program = (code: string, value: string): string =>
  `${POINT}${code} function test() { var p = new P(1, 2); return ${value} + " " + p.who(); }`;

describe("#10699 patterns in the head of a for-of", { timeout: 120_000 }, () => {
  it.each([
    [
      "a pattern in a pattern, with defaults",
      "function f(l) { var s = ''; for (const { a: { b }, c = b + 1 } of l) s += b + c + ','; return s; }",
      "f([{ a: { b: 1 }, c: 2 }, { a: { b: 3 }, c: undefined }])",
      ["{ a: { b: 1 }, c: 2 }", "{ a: { b: 3 }, c: undefined }", "{ b: 1 }", "{ b: 3 }"],
    ],
    [
      "names that are stored again and kept by closures",
      "function f(l) { var g = []; for (let { a } of l) { a += 1; g.push(() => a++); } return g.map((e) => e() + e()).join(); }",
      "f([{ a: 1 }, { a: 5 }])",
      ["{ a: 1 }", "{ a: 5 }"],
    ],
    [
      "a var",
      "function f(l) { for (var { a } of l); return a; }",
      "f([{ a: 1 }, { a: 'x' }])",
      ["{ a: 1 }", "{ a: 'x' }"],
    ],
    [
      "the entries of a map",
      "function f(m) { var s = 0; for (const [k, { v }] of m) s += k * v; return s; }",
      "f(new Map([[2, { v: 3 }], [4, { v: 5 }]]))",
      // What a built-in constructor gets is no struct.
      [],
    ],
    [
      "a set and a generator",
      "function* g() { yield { a: 1 }; yield { a: 2 }; } function f(l) { var s = 0; for (const { a } of l) s += a; return s; }",
      "f(new Set([{ a: 5 }])) + f(g())",
      ["{ a: 1 }", "{ a: 2 }"],
    ],
    [
      "characters beside objects",
      "function f(l) { var s = 0; for (const { length } of l) s += length; return s; }",
      "f('abc') + f([{ length: 7 }])",
      ["{ length: 7 }"],
    ],
    [
      "an element that is missing",
      "function f(l) { var s = ''; try { for (const { a } of l) s += a; } catch (e) { s += e.name; } return s; }",
      "f([{ a: 1 }, , { a: 2 }])",
      ["{ a: 1 }", "{ a: 2 }"],
    ],
    [
      "objects that the loop makes",
      "function f() { var l = [{ n: 3 }], s = ''; for (const { n } of l) { s += n; if (n > 0) l.push({ n: n - 1 }); } return s; }",
      "f()",
      ["{ n: 3 }", "{ n: n - 1 }"],
    ],
    ["a rest", "function f(l) { for (const { a, ...rest } of l) return a + rest.b; }", "f([{ a: 1, b: 2 }])", []],
  ])("%s", async (_name, code, value, literals) => {
    await checkLiterals(program(code, value), literals);
  });

  it("reads pairs of proven arrays and instances of classes", async () => {
    const source = program(
      `class Q { constructor(x) { this.x = x; } get z() { return this.x + 1; } }
       function f(l) { var s = 0; for (const { x, z } of l) s += x * z; return s; }
       function g(l) { var s = 0; for (const [a, b] of l) s += a * b; return s; }`,
      "f([new Q(4), new Q(5)]) + g([[1, 2], [3, 4]])",
    );
    await check(source, ["P", "Q"]);
  });

  it("leaves the structs of the program where nothing is known of a for-await", async () => {
    const source = program(
      "async function f(l) { for await (const { a } of l) return a; } f([{ a: 1 }]); var o = { b: 1 };",
      "o.b",
    );
    await checkLiterals(source, []);
  });

  it("states what holds while the program runs", () => {
    const source = `${POINT} function f(l) { let s = ""; for (const { x, y: { z } = { z: 7 } } of l) s += x + z; return s; }
      const l = [{ x: 1, y: { z: 2 } }, { x: "a", y: undefined }]; f(l); f(new Set(l));
      for (const { x, who } of [new P(1, 2), new P(3, 4)]) l.push({ x, y: { z: typeof who } }); f(l);`;
    const { wrong, accesses, thrown } = checkStructs(source);
    expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
    expect(accesses).toBeGreaterThan(12);
  });
});
