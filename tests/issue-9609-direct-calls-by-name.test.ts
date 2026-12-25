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
      "with other parameters or no plain body",
      `function f(p, n = 2) { return p.v + n; } function g(...ps) { return ps.length; } function* h(p) { yield p.v; }
      function test() { return "" + f(new P(1)) + g(new P(1), 2) + [...h(new P(7))]; }`,
    ],
  ])("leaves one %s to the general call", (_, source) =>
    agrees(`${POINT} ${source}`, source.includes("swap") ? ["swap"] : []),
  );
});
