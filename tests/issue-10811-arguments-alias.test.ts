// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10811 — `var args = arguments;`: the entry frame serves the variable as it serves the name `arguments`, where the
// code only reads the length and supplied elements through it. Any other use keeps the object.
import { afterEach, describe, expect, it, vi } from "vitest";
import { argumentsUsePlan } from "../src/ir/analysis/ast-scope.js";
import { forEachChild, ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
const FIRST_LAST = "var r = ''; const a = arguments; for (let i = 0; i < a.length; i++) r += a[i] + ','; return r;";

describe("#10811 — another name of the arguments object", () => {
  it.each([
    ["a count down to the first", `function f() { ${LAST_FIRST} }`],
    ["a count up", `function f() { ${FIRST_LAST} }`],
    [
      "a method, without the last one",
      "var o = { m() { var a = arguments; for (let i = a.length - 2; i >= 1; --i) g(a[i]); } };",
    ],
    ["the length alone", "function f() { var n = 1, a = arguments; return a.length + n; }"],
    [
      "a property and a label of the same name",
      "function f() { var a = arguments; a: for (var i = 0; i < a.length; i++) { g.a = { a: a[i] }; break a; } }",
    ],
  ])("finds %s", (_label, source) => expect(aliasIn(source)).toBe("a"));

  it.each([
    ["a second store", "a = [];"],
    ["a store in an arrow", "(() => { a = 1; })();"],
    ["a written element", "for (var i = 0; i < a.length; i++) a[i] = 1;"],
    ["a counted element", "for (var i = 0; i < a.length; i++) a[i]++;"],
    ["a deleted element", "for (var i = 0; i < a.length; i++) delete (a[i]);"],
    ["a called element", "for (var i = 0; i < a.length; i++) a[i]();"],
    ["an optional read", "for (var i = 0; i < a.length; i++) a?.[i];"],
    ["a written length", "a.length = 0;"],
    ["a deleted length", "delete a.length;"],
    ["a position that may be missing", "a[0];"],
    ["a position behind the last one", "for (var i = 0; i <= a.length; i++) a[i];"],
    ["a position behind the last one, counted down", "for (var i = a.length; i >= 0; i--) a[i];"],
    ["a position in front of the first one", "for (var i = a.length - 1; i >= -1; i--) a[i];"],
    ["the counter after the last turn", "for (var i = 0; i < a.length; i++) ; a[i];"],
    ["the counter in the step", "for (var i = 0; i < a.length; i++, a[i]) ;"],
    ["a fraction", "for (var i = 0.5; i < a.length; i++) a[i];"],
    ["a counter that the loop changes", "for (var i = 0; i < a.length; i++) { i = x; a[i]; }"],
    ["another list's length", "for (var i = 0; i < x.length; i++) a[i];"],
    ["an escape", "g(a);"],
    ["another property", "a.callee;"],
    ["a read in an arrow", "(() => a.length)();"],
    ["a read in a function", "(function () { return a.length; })();"],
    ["a read in a class", "class C { y = a.length; }"],
    ["a second variable of the name", "{ let a = 1; }"],
    ["eval", "eval('a');"],
    ["a store to the name arguments", "arguments = 1;"],
    ["a read of arguments beside it", "g(arguments[x]);"],
    ["a written element of arguments", "arguments[0] = 1; for (var i = 0; i < a.length; i++) a[i];"],
  ])("keeps the object for %s", (_label, code) => {
    expect(aliasIn(`function f() { var a = arguments; ${code} return a.length; }`)).toBeUndefined();
  });
  it.each([
    ["a resource", "function f() { using a = arguments; return a.length; }"],
    ["a read before the variable has it", "function f() { var n = a ? a.length : 0; var a = arguments; return n; }"],
    ["a function with parameters", `function f(x) { ${LAST_FIRST} }`],
  ])("keeps the object of %s", (_label, source) => expect(aliasIn(source)).toBeUndefined());

  it.each([
    [
      "every arity, as a declaration, a value, a method and through apply",
      `function f() { ${LAST_FIRST} } function p() { ${FIRST_LAST} } var o = { m: p }, v = f;` +
        " var out = f() + f(1) + f(1, 'b', null) + '/' + p() + p(1) + p(1, 2, 3) + '/' + v(1, 2) + o.m(4, 5, 6) + f.apply(null, [7, 8]);",
    ],
    [
      "positions that are not there, and a constructor",
      "function C() { var a = arguments; this.n = a.length; this.x = a[0]; this.y = a[1]; }" +
        " function g() { var a = arguments; var i = -1; return '' + a[i] + a[3] + a[2.5]; }" +
        " var c = new C(1), out = '' + c.n + c.x + c.y + g(1, 2, 3);",
    ],
    [
      "a prototype with elements",
      `Object.prototype[3] = 'p'; function f() { ${FIRST_LAST} } function g(x) { var a = arguments; return a[3]; }` +
        " var out = f(4, 5) + g(4, 5);",
    ],
    [
      "parameters that another binding hides, classes and keys that change their kind",
      "function f(x) { var a = arguments; { let x = 9; return a[0] + x; } }" +
        " function g(x) { var a = arguments; class C { y = a[0]; } return new C().y; }" +
        " function h(x) { var a = arguments, r = '', i = 0, j = 0; for (var n = 0; n < 2; n++) { r += a[i | 0] + ','; r += a[j] + ','; i = j; i = x; j = i; } return r; }" +
        " var out = '' + f(4) + g(5) + h('length', 2);",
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
    [
      "texts of objects and lists, where the loop reads supplied elements only",
      "function f() { var a = arguments, s = ''; for (var i = 0; i < a.length; i++) s += a[i]; return s; }" +
        " function g(x) { var s = ''; for (var i = arguments.length - 1; i >= 0; i--) s += arguments[i]; return s + x; }" +
        " var out = f([1, 2]) + f({}) + f({ toString() { return 'q'; } }, 3) + ['a', 'b'].map(f) + g([3, 4], 5) + g();",
    ],
    [
      "counters that are read later, by nested code and behind the loop",
      "function f(x) { var r = [], i; for (var i = 0; i < arguments.length; i++) r.push(() => arguments[i]); return r.length + '' + r[0]() + arguments[i]; }" +
        " function g(x) { var r = []; for (let i = 0; i < arguments.length; i++) r.push(() => arguments[i]); return r[0]() + r[1](); }" +
        " var out = f(1, 2) + g(3, 4);",
    ],
    [
      "a comparison of an object with a number where arguments are read by position",
      "function f() { return arguments[0]; } var o = { valueOf() { return 5; } }; var out = '' + (f(o) == 5) + f();",
    ],
  ])("agrees with node: %s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);
});
