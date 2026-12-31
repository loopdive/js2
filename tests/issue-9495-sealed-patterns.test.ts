// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9495: an object pattern reads the slots of a struct, and a direct call hands the struct to a parameter that is one. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, checkCalls, checkLiterals, engineAnswerOf, POINT, run, textOf } from "./helpers/sealed-programs.js";

const program = (code: string, value: string): string =>
  `${POINT}${code} function test() { var p = new P(1, 2); return ${value} + " " + p.who(); }`;

describe("#9495 object patterns and structs", { timeout: 120_000 }, () => {
  it("reads the slots without a lookup", async () => {
    // The variable keeps the object, so that `area` stays a call (#10696).
    const source = program(
      "var o = { w: 4, h: { v: 5 } }; function area({ w, h: { v } }) { return w * v; }",
      "area(o)",
    );
    const text = await textOf(source, "area");
    expect(text).toContain("struct.get");
    expect(text).not.toMatch(/call \$\w*(member_get|__dyn_get)/);
  });

  it.each([
    ["a parameter", "function area({ w, h }) { return w * h; }", "area({ w: 4, h: 5 })", ["{ w: 4, h: 5 }"]],
    [
      "a declaration",
      "var o = { a: 1, b: 2 }; function f() { const { a, b: c } = o; return a + c; }",
      "f()",
      ["{ a: 1, b: 2 }"],
    ],
    [
      "names of the top level",
      "var o = { a: 1, b: 'x' }; var { a, b } = o; let { a: c } = o; const { b: d } = o;",
      "a + b + c + d",
      ["{ a: 1, b: 'x' }"],
    ],
    [
      "keys that are strings",
      "var o = { 'a-b': 1 }; function f() { const { 'a-b': x } = o; return x; }",
      "f()",
      ["{ 'a-b': 1 }"],
    ],
    [
      "a pattern in a pattern",
      "function f({ a: { b }, c }) { return b + c; }",
      "f({ a: { b: 1 }, c: 2 })",
      ["{ a: { b: 1 }, c: 2 }", "{ b: 1 }"],
    ],
    ["a default that is not needed", "function f({ a = 7 }) { return a; }", "f({ a: 1 })", ["{ a: 1 }"]],
    [
      "a default for undefined",
      "function f({ a = 7, b = a + 1 }) { return a + ' ' + b; }",
      "f({ a: undefined, b: null }) + f({ a: 0, b: undefined })",
      ["{ a: 0, b: undefined }", "{ a: undefined, b: null }"],
    ],
    [
      "a default for a pattern",
      "function f({ a: { b } = { b: 3 } }) { return b; }",
      "f({ a: undefined }) + f({ a: { b: 1 } })",
      ["{ a: undefined }", "{ a: { b: 1 } }", "{ b: 1 }", "{ b: 3 }"],
    ],
    [
      "a default for the parameter",
      "function f({ a } = { a: 3 }) { return a; }",
      "f() + f({ a: 1 })",
      ["{ a: 1 }", "{ a: 3 }"],
    ],
    ["a missing property", "function f({ a, zzz }) { return a + String(zzz); }", "f({ a: 1 })", ["{ a: 1 }"]],
    [
      "a property of Object.prototype",
      "Object.prototype.up = 4; function f({ a, up }) { return a + up; }",
      "f({ a: 1 })",
      ["{ a: 1 }"],
    ],
    [
      "names that are stored again",
      "function f({ a, b }) { a += b; b = 'x'; return a + b; }",
      "f({ a: 1, b: 2 })",
      ["{ a: 1, b: 2 }"],
    ],
    [
      "a Boolean's name with a number later",
      "function f({ b }) { b = 9; return b; }",
      "f({ b: true })",
      ["{ b: true }"],
    ],
    [
      "a text's name with a number later",
      "function f(o) { let { b } = o; b = 9; return b; }",
      "f({ b: 's' })",
      ["{ b: 's' }"],
    ],
    [
      "a text's name with an object later",
      "function f({ b }) { b = { a: 1 }; return b.a; }",
      "f({ b: 's' })",
      ["{ a: 1 }", "{ b: 's' }"],
    ],
    [
      "a Boolean's name with null later",
      "function f(o) { var { b } = o; b = null; return b; }",
      "f({ b: false })",
      ["{ b: false }"],
    ],
    [
      "names in a closure",
      "function f({ a }) { var g = function () { return a++; }; g(); return a + g(); }",
      "f({ a: 1 })",
      ["{ a: 1 }"],
    ],
    [
      "a value that is undefined first",
      "var o; function f() { try { var { a } = o; } catch (e) { return e instanceof TypeError; } return a; } var s = '' + f(); o = { a: 1 };",
      "s + f()",
      ["{ a: 1 }"],
    ],
    [
      "an empty pattern",
      "function f({}) { return 1; } var s = ''; try { f(null); } catch (e) { s += e.name; }",
      "s + f({ a: 1 })",
      ["{ a: 1 }"],
    ],
    [
      "two kinds of objects",
      "function f({ a }) { return a; }",
      "f({ a: 1 }) + f({ b: 2, a: 'x' })",
      ["{ a: 1 }", "{ b: 2, a: 'x' }"],
    ],
    [
      "an object and a string",
      "function f({ length }) { return length; }",
      "f({ length: 1 }) + f('abc')",
      ["{ length: 1 }"],
    ],
    [
      "a store after the pattern",
      "var o = { a: 1 }; function f() { const { a } = o; o.a = 9; return a + o.a; }",
      "f()",
      ["{ a: 1 }"],
    ],
    [
      "the arguments beside it",
      "function f({ a }, b) { a = 5; return a + arguments[0].a + arguments.length + b; }",
      "f({ a: 1 }, 2)",
      ["{ a: 1 }"],
    ],
    ["a rest", "function f({ a, ...rest }) { return a + rest.b; }", "f({ a: 1, b: 2 })", []],
    ["a computed key", "var k = 'a'; function f({ [k]: x }) { return x; }", "f({ a: 1 })", []],
    ["an array pattern in it", "function f({ a: [b] }) { return b; }", "f({ a: [1] })", ["{ a: [1] }"]],
    [
      "the head of a loop",
      "function f(l) { var s = 0; for (const { a } of l) s += a; return s; }",
      "f([{ a: 1 }, { a: 2 }])",
      ["{ a: 1 }", "{ a: 2 }"],
    ],
    ["an assignment", "var a; function f() { ({ a } = { a: 5 }); return a; }", "f()", []],
    [
      "a generator and an async function",
      "function* g({ a }) { yield a; } async function h({ a }) { return a; } h({ a: 3 });",
      "g({ a: 1 }).next().value",
      ["{ a: 1 }", "{ a: 3 }"],
    ],
  ])("%s", async (_name, code, value, literals) => {
    await checkLiterals(program(code, value), literals);
  });

  // (#9512, #9530, #9547) Beside getters, private fields and defaults of parameters.
  it.each([
    [
      "a getter runs once, at its place",
      `var log = []; class C { #n; constructor(n) { this.#n = n; this.k = n; }
        get a() { log.push("a" + this.#n); this.k++; return this.#n; } get b() { log.push("b"); return this.k; } }
      function f({ a, k, b }) { return [a, k, b].join(); }`,
      "f(new C(4)) + log.join()",
    ],
    [
      "a default that reads the names of a pattern before it",
      "function f({ a, b }, c = a + b, d = c * 2) { return [a, b, c, d].join(); }",
      "f({ a: 1, b: 2 }) + f({ a: 1, b: 2 }, 9) + f({ a: 1, b: 2 }, undefined, null)",
    ],
    [
      "a pattern that throws before the default after it runs",
      `var log = []; function g() { log.push("g"); return 1; } function f({ a }, b = g()) { return a + b; }
      function tried(x) { try { return f(x); } catch (e) { return e instanceof TypeError; } }`,
      "[tried(null), tried({ a: 1 }), log.length].join()",
    ],
    [
      "the names of a constructor's pattern beside the fields",
      "class D { #sum = 0; n = 5; constructor({ a, b }) { this.#sum = a + b + this.n; } get sum() { return this.#sum; } }",
      "new D({ a: 1, b: 2 }).sum",
    ],
    [
      "a name that gets a value of another type",
      "function f({ a, s }) { a = a + '!'; s = 5; return a + s; }",
      "f({ a: 1, s: 'x' })",
    ],
  ])("keeps %s", async (_, code, value) => {
    const source = program(code, value);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("takes instances of constructors and classes apart", async () => {
    const source = program(
      `class Q { constructor(x) { this.x = x; } twice() { return 2; } get z() { return 3; } }
       function f({ x, who }) { return x + typeof who; } function g({ x, twice, z }) { return x + twice() + z; }`,
      "f(p) + g(new Q(4))",
    );
    await check(source, ["P", "Q"]);
  });

  it("hands a struct to a method whose parameter is a pattern", async () => {
    const source = program(
      "P.prototype.add = function ({ dx, by: { dy } }, k) { return this.x + dx + dy * k; };",
      "p.add({ dx: 1, by: { dy: 2 } }, 3)",
    );
    await checkCalls(source, ["p.add", "p.who"]);
    await checkLiterals(source, ["{ dx: 1, by: { dy: 2 } }", "{ dy: 2 }"]);
  });

  it("throws where such a method gets nothing to take apart", async () => {
    const source = program(
      `P.prototype.add = function ({ dx }) { return this.x + dx; };
       function f(o) { try { return new P(1, 2).add(o); } catch (e) { return e.name; } }`,
      "f({ dx: 1 }) + f(null) + f()",
    );
    await checkCalls(source, ["new P(1, 2).add", "p.who"]);
    await checkLiterals(source, ["{ dx: 1 }"]);
  });

  it.each(["standalone", "linear"] as const)("gives the same on %s", async (target) => {
    const source = `class K { constructor(x) { this.x = x; } } const k = new K(2);
      function f({ a: { b }, c, d = 3 }) { c += d; return b * c; }
      export function run(n: number): number { const { x } = k; let { x: y } = k; y = true; return f({ a: { b: n }, c: x }) + +y; }`;
    const built = await compilePreparedBenchmark(
      { files: { "./e.ts": `// @ts-nocheck\n${source}` }, entry: "./e.ts" },
      { target },
    );
    if (!built.ok) throw new Error(built.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(built.binary as BufferSource));
    (exports.__module_init as undefined | (() => void))?.();
    expect((exports.run as (n: number) => number)(4)).toBe(21);
  });

  it("states what holds while the program runs", () => {
    const source = `${POINT} function f({ x, y: { z } }, { w } = { w: 1 }) { const { q, r = 2 } = { q: x }; return z + w + q + r; }
      P.prototype.m = function ({ a }) { return a; }; const { x } = new P(3, 4);
      f({ x: 1, y: { z: 2 } }); f({ x: 5, y: { z: 6 } }, { w: "a" }); new P(1, 2).m({ a: x });`;
    const { wrong, accesses, thrown } = checkStructs(source);
    expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
    expect(accesses).toBeGreaterThan(8);
  });
});
