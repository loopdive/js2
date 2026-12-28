// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9609: a call of a plain function by its name goes to its typed body, where the function stays under that name.
import { describe, expect, it } from "vitest";
import { engineAnswerOf, namedCalls, run } from "./helpers/sealed-programs.js";

const POINT = `function P(v) { this.v = v; } P.prototype.get = function () { return this.v; };`;

/** The program answers as the engine does and calls `named` directly by their names, besides what the reader calls. */
async function agrees(source: string, named: readonly string[]): Promise<void> {
  expect((await run(source)).answer).toBe(engineAnswerOf(source));
  expect(namedCalls().filter((name) => name !== "test" && name !== "u")).toEqual(named);
}

describe("#9609 calls of functions by their names", { timeout: 240_000 }, () => {
  it.each([
    [
      "with instances and null",
      ["build", "count"],
      `function T(l, r) { this.l = l; this.r = r; }
      function build(d) { return d === 0 ? null : new T(build(d - 1), build(d - 1)); }
      function count(t) { return t === null ? 0 : 1 + count(t.l) + count(t.r); }
      function test() { return "" + count(build(5)) + count(null); }`,
    ],
    [
      "with too few and too many arguments",
      ["f"],
      `function f(p, q) { return p === undefined ? "none" : p.v + "" + q; }
      function test() { return f() + f(undefined) + f(new P(1)) + f(new P(2), 5) + f(new P(2), 5, 6); }`,
    ],
    [
      "with a default value",
      ["f"],
      `function f(p, n = 2) { return p.v + n; } function test() { return "" + f(new P(1)) + f(new P(1), 5); }`,
    ],
    [
      "with arguments that run in order",
      ["a", "f"],
      `var log = ""; function a(x) { log += x; return new P(x); } function f(p, q) { log += "f"; return p.v + q.v; }
      function test() { return f(a(1), a(2), a(3)) + log; }`,
    ],
    [
      "that return each other's results",
      ["even", "odd"],
      `function even(p, n) { "use strict"; return n <= 0 ? p : odd(p, n - 1); }
      function odd(p, n) { "use strict"; return even(p, n - 1); }
      function test() { return "" + even(new P(8), 5001).v; }`,
    ],
    [
      "that a variable holds later",
      ["f"],
      `var out = ""; try { f(new P(1)); } catch (e) { out += e instanceof TypeError; }
      var f = function (p) { return p.v; }; out += f(new P(4)); function test() { return out; }`,
    ],
  ])("runs one %s", (_, named, source) => agrees(`${POINT} ${source}`, named));

  it.each([
    [
      "that looks at its this",
      `function f(p) { return typeof this + (this.v || "none") + p.v; } P.prototype.f = f;
      function test() { var p = new P(3); return f(new P(1)) + p.f(new P(2)) + f.call(p, p); }`,
    ],
    [
      "that an argument replaces",
      `function f(p) { return "old" + p.v; }
      function swap() { f = function (p) { return "new" + p.v; }; return new P(1); }
      function test() { return f(swap()) + f(new P(2)); }`,
    ],
    [
      "that counts its arguments",
      `function f(p) { return arguments.length + p.v; } function test() { return "" + f(new P(1), 2, 3); }`,
    ],
    [
      "with a rest parameter or no plain body",
      `function g(...ps) { return ps.length; } function* h(p) { yield p.v; }
      function test() { return "" + g(new P(1), 2) + [...h(new P(7))]; }`,
    ],
  ])("leaves one %s to the general call", (_, source) =>
    agrees(`${POINT} ${source}`, source.includes("swap") ? ["swap"] : []),
  );

  // `source-number-vectors.ts` gives these arrays a form of their own on both sides of a call.
  it.each([
    [
      "takes one",
      ["add", "length"],
      `function length(a) { return a.length; } function add(a, n) { a.push(n); return a[0] + a.length; }
      function test() { const a = [1.5]; return "" + length([1, 2]) + add(a, 2) + add(a, 3) + a[2]; }`,
    ],
    [
      "gives one",
      ["make", "sum"],
      `function make(n) { const a = []; for (let i = 0; i < n; i++) a.push(i * 1.5); return a; }
      function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }
      function test() { make(2); return "" + sum(make(5)); }`,
    ],
    [
      "hands one on",
      ["double", "make", "more", "sum"],
      `"use strict"; function make(n) { const a = []; for (let i = 0; i < n; i++) a.push(i); return a; }
      function more(n) { return make(n + 1); } function double(a) { return a.map((x) => x * 2); }
      function sum(a) { let s = 0; for (const x of a) s += x; return s; }
      function test() { return "" + sum(double(more(5))); }`,
    ],
    [
      "takes and gives a typed one",
      ["fill", "make"],
      `function make() { return new Float64Array(4); } function fill(a, v) { a[1] = v; return a; }
      function test() { return "" + fill(make(), 2.5)[1] + fill(new Uint8Array(2), 258)[1]; }`,
    ],
    [
      "takes an empty one",
      ["fill", "length"],
      `function length(a, b) { return a.length + b.length; }
      function fill(a, n) { if (n === 0) return a; a.push(n); return fill(a, n - 1); }
      function test() { return "" + length([1], []) + length([], [1, 2]) + fill([], 5).length; }`,
    ],
  ])("runs one that %s of the arrays of numbers", async (_, named, source) => {
    for (const target of ["standalone", "linear"]) {
      const program = `${source} var p = new P(1); ${POINT}`;
      expect((await run(program, "real", { target })).answer).toBe(engineAnswerOf(program));
      expect(namedCalls().filter((name) => name !== "test" && name !== "u")).toEqual(named);
    }
  });

  // The engine has no proper tail calls (§15.10).
  it.each([
    ["an instance", "n === 0 ? p : f(p, n - 1)", "new P(4)", ".v"],
    ["an instance behind `&&`", "p && (n === 0 ? p : f(p, n - 1))", "new P(4)", ".v"],
    ["an instance or null", "n === 0 ? p : (n < 0 ? null : f(p, n - 1))", "new P(4)", ".v"],
    ["an array of numbers", "n === 0 ? p : f(p, n - 1)", "[3, 4]", "[1]"],
    ["a method's instance", "n === 0 ? p : p.again(n - 1)", "new P(4)", ".v"],
  ])("gives up the frame of a call whose result is %s among several values", async (_, result, given, read) => {
    const source = `"use strict"; ${POINT} P.prototype.again = function (n) { return n === 0 ? this : f(this, n - 1); };
      var q = new P(1); function f(p, n) { return ${result}; } function test() { return "" + f(${given}, 100000)${read}; }`;
    for (const target of ["standalone", "linear"]) expect((await run(source, "real", { target })).answer).toBe("4");
    expect(namedCalls()).toContain("f");
  });

  it.each(["map((x) => x)", "filter((x) => x)", "slice(0)", "concat([3])"])(
    "gives what a changed species of arrays makes in %s",
    async (call) => {
      const change = `Object.defineProperty(Array, Symbol.species, { value: function (n) { return { mine: n }; } });`;
      for (const [store, name] of [
        ["function f()", "f"],
        ["P.f = function ()", "P.f"],
      ] as const)
        await agrees(
          `${POINT} ${store} { ${change} return [1, 2].${call}.mine; }; function test() { return "" + ${name}(); }`,
          name === "f" ? ["f"] : [],
        );
    },
  );
});
