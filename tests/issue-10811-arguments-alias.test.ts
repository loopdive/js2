// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10811 — `var args = arguments;`: the entry frame serves the variable as it serves the name `arguments`, where the
// code only reads the length and numbered elements through it. Any other use keeps the object.
import { afterEach, describe, expect, it, vi } from "vitest";
import { argumentsUsePlan } from "../src/ir/analysis/ast-scope.js";
import { forEachChild, ts } from "../src/ts-api.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

/** The name that the first function of `source` is found to give its arguments object. */
function aliasIn(source: string): string | undefined {
  const file = ts.createSourceFile("t.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const find = (node: ts.Node): ts.SignatureDeclaration | undefined =>
    ts.isFunctionLike(node) ? node : forEachChild(node, find);
  return argumentsUsePlan(find(file)!).alias?.text;
}

const LAST_FIRST = "var r = ''; var a = arguments; for (var i = a.length - 1; i >= 0; i--) r += a[i] + ','; return r;";

describe("#10811 — another name of the arguments object", () => {
  it.each([
    ["a count down to the first", `function f() { ${LAST_FIRST} }`],
    [
      "a count up, all in one statement",
      "function f(x) { var a = arguments, d = 0, e = a.length, k = d; for (; d < e; d += 1) g(a[d], a[e - 1], a[k]); }",
    ],
    [
      "a constant and a counter of a block",
      "function f() { const a = arguments; for (let i = 0; i < a.length; i++) g(a[i]); }",
    ],
    ["a method and a literal position", "var o = { m() { var a = arguments; return a[0] + a.length; } };"],
    [
      "a property and a label of the same name",
      "function f() { var a = arguments; a: for (;;) { g.a = { a: a[0] }; break a; } }",
    ],
  ])("finds %s", (_label, source) => expect(aliasIn(source)).toBe("a"));

  it.each([
    ["a second store", "a = [];"],
    ["a store in an arrow", "(() => { a = 1; })();"],
    ["a written element", "a[0] = 1;"],
    ["a deleted element", "delete a[0];"],
    ["a called element", "a[0]();"],
    ["an optional read", "a?.[0];"],
    ["an escape", "g(a);"],
    ["another property", "a.callee;"],
    ["a read in an arrow", "(() => a[0])();"],
    ["a read in a function", "(function () { return a[0]; })();"],
    ["a second variable of the name", "{ let a = 1; }"],
    ["eval", "eval('a');"],
    ["a key that may be a text", "a[x];"],
    ["a key that may be undefined yet", "if (x) { var k = 0; } a[k];"],
    ["a key that a loop over names gives", "for (var k in x) a[k];"],
    ["a key that is undefined at first", "let k; a[k]; k = 1;"],
    ["a key that is a sum with a text", "var k = 0; k += x; a[k];"],
    ["a key whose variable has no value yet", "var k = k; a[k];"],
    ["a key that depends on a text", "var j = x, k = j; a[k];"],
    ["a key of a catch clause", "var k = 1; try { g(); } catch (k) { a[k]; }"],
    ["a store to the name arguments", "arguments = 1;"],
  ])("keeps the object for %s", (_label, code) => {
    expect(aliasIn(`function f(x) { var a = arguments; ${code} return a[0]; }`)).toBeUndefined();
  });
  it("keeps the object of a resource", () =>
    expect(aliasIn("function f() { using a = arguments; return a[0]; }")).toBeUndefined());
  it("keeps the object where the variable is read before it has one", () =>
    expect(aliasIn("function f() { var n = a ? a.length : 0; var a = arguments; return n; }")).toBeUndefined());

  it.each([
    [
      "every arity, as a declaration, a value, a method and through apply",
      `function f() { ${LAST_FIRST} } function p(x, y) { ${LAST_FIRST} } var o = { m: p }, v = f;` +
        " var out = f() + f(1) + f(1, 'b', null) + '/' + p() + p(1) + p(1, 2, 3) + '/' + v(1, 2) + o.m(4, 5, 6) + f.apply(null, [7, 8]);",
    ],
    [
      "a parameter that changes: sloppy code sees it, strict code does not",
      "function s(x) { var a = arguments; x = 2; return a[0] + '' + a.length; }" +
        " function t(x) { 'use strict'; var a = arguments; x = 2; return a[0] + '' + a.length; }" +
        " var out = s(1) + s() + t(1) + t();",
    ],
    [
      "elements that are not there, and a constructor",
      "function C() { var a = arguments; this.n = a.length; this.x = a[0]; this.y = a[1]; }" +
        " function g() { var a = arguments; var i = -1; return '' + a[i] + a[3] + a[2.5]; }" +
        " var c = new C(1), out = '' + c.n + c.x + c.y + g(1, 2, 3);",
    ],
    [
      "uses that need the object",
      "function f(x) { var a = arguments; a[0] = 5; return x + [].slice.call(a).join(); }" +
        " function g(x, k) { var a = arguments; return '' + a[k] + typeof a; } function h() { var a = arguments; return () => a[0]; }" +
        " var out = f(1, 2) + g(3, '0') + g(4, 'length') + h(9)();",
    ],
    [
      "a list whose records are compared with a number",
      "function P(a, b) { this.a = a; this.b = b; } var q;" +
        " function list() { var r = null, a = arguments; for (var i = a.length - 1; i >= 0; i--) r = new P(a[i], r); return r; }" +
        " var out = ''; for (var k = 0; k < 3; k++) { out += q == 5; q = list(k, 'b', q == 5 ? null : 3); } out += q.a + q.b.a + q.b.b.a;",
    ],
  ])("agrees with node: %s", (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);
});
