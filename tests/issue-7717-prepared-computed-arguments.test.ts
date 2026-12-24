// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7717 — `arguments[k]` with a key evaluated at run time, through the strict Prepared entry as an original-harness
// script compiles it: in a function declaration (called directly at any arity, or as a value) and a function expression
// (dispatched, as a method, through `call`/`apply`, or as a typed closure call). A Number key reads a supplied formal,
// an extra or a missing position; any other key and an inherited missing position end at the run-time abort with the
// reason they had before. (#8151) A use the entry frame does not serve builds the arguments object instead, except
// in an arrow, which still refuses.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownArgumentsObjectUse } from "../src/ir/analysis/ast-scope.js";
import { ts } from "../src/ts-api.js";
import { abortBodies, abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const COLLECT = "var plugins = [], len = arguments.length; while (len--) plugins[len] = arguments[len];";

describe("#7717 — run-time arguments keys", () => {
  it.each([
    [
      "acorn's extend as a function expression method and as a declaration called over arity",
      `var P = {}; P.extend = function () { ${COLLECT} return plugins.join('|'); };` +
        ` function extend() { ${COLLECT} return plugins.join('|'); }` +
        " var out = P.extend(1, 2) + '/' + P.extend() + '/' + extend(1, 2) + '/' + extend() + '/' + extend('a', 'b', 'c');",
    ],
    [
      "reassigned formals (strict keeps the original, sloppy the current) and keys that name no position",
      "function f(a, b) { a = 7; var i = 0; return '' + arguments[i] + arguments[i + 1]; }" +
        " function s(a, b) { 'use strict'; a = 7; var i = 0; return '' + arguments[i] + arguments[i + 1]; }" +
        " var e = function (a) { a = 8; var i = 0; return '' + arguments[i]; };" +
        " function k(a) { var x = 1.5, m = -1, z = -0, big = 2 ** 32; return '' + arguments[x] + arguments[m] + arguments[z]" +
        " + arguments[big] + arguments[3] + arguments[x * 2]; }" +
        " var g = f, h = s; var out = f(1, 2) + g(1) + s(1, 2) + h(1) + e(2) + k(4, 5, 6) + k();",
    ],
    [
      "through call, apply, a method and a typed closure call, with a recursive call between entry and read",
      "var f = function (a) { var i = 0, n = arguments.length, r = ''; if (a > 0) r = f(a - 1, 'x');" +
        " for (; i < n; i++) r += ':' + arguments[i]; return r; };" +
        " var o = { m: f }; function mk() { return function () { var i = 0; return arguments[i]; }; } var t = mk();" +
        " var out = f.call(null, 1, 2, 3) + '/' + f.apply(null, [1, 2, 3]) + '/' + o.m(1, 2, 3) + '/' + t(5) + '/' + f(2);",
    ],
    [
      "a declaration under, at and over arity, directly and as a value",
      "function d(a, b) { var r = '', i; for (i = 0; i < 4; i++) r += arguments[i] + ','; return r; } var v = d;" +
        " var out = d() + d(1) + d(1, 2) + d(1, 2, 3) + v(1, 2, 3, 4) + v(1);",
    ],
  ])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

  it(
    "test262 language/types/list/S8.8_A2_T3.js (its function, inlined)",
    () =>
      agreesWithNode(
        'function __mFunc(){var __accum=""; for (var i = 0; i < arguments.length; ++i){__accum += arguments[i]};return __accum;};' +
          '\nvar out = __mFunc("A", "B", "C", "D", "E", "F");',
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it.each([
    ["a string key", "function f(a) { var k = '0'; return arguments[k]; } var g = f; g(1);"],
    ["a string argument as the key", "function f(a, k) { return arguments[k]; } var g = f; g(1, '0');"],
    ["a boolean argument as the key", "function f(a, k) { return arguments[k]; } var g = f; g(1, true);"],
    [
      "an absent position Object.prototype has",
      "function f(a) { var i = 5; return arguments[i]; } var g = f; Object.prototype[5] = 1;" +
        " try { g(1); } finally { delete Object.prototype[5]; }",
    ],
  ])("%s ends at the run-time abort", (_label, source) => abortsAtRunTime(source, runnerOptions()), SLOW);

  it(
    'a boolean key on the i32 carrier (it names the property "true", not a position) demotes',
    async () => {
      const demoted = (name: string) => `${name}: a computed arguments key must be a number or a dynamic value`;
      expect(
        await abortBodies(
          "function t(a, b) { return arguments[true]; }" +
            " function v(a, b) { var k = true; return arguments[k]; }" +
            " function c(a, b) { return arguments[a > b]; }" +
            " var e = function (a, b) { var k = false; return arguments[!k]; };" +
            " var keep = [t, v, c, e];",
          runnerOptions(),
        ),
      ).toEqual([...["t", "v", "c"].map(demoted), demoted("<module-init>__closure_3")]);
    },
    SLOW,
  );

  it(
    "a use the entry frame does not serve keeps its abort reason",
    async () => {
      expect(
        await abortBodies(
          "function r(a) { arguments = [a]; var i = 0; return (() => arguments[i])(); } var keep = [r];",
          runnerOptions(),
        ),
      ).toEqual(["r: ir/from-ast: arguments object beyond arguments.length (r)"]);
    },
    SLOW,
  );

  // (#8151) A declaration's entry, and a nested one's, builds its own arguments object: these uses agree with node.
  it(
    "writes, deletes, escapes and nested reads through a built arguments object",
    () =>
      agreesWithNode(
        "function w(a) { var i = 0; arguments[i] = 3; return a; }" +
          " function d(a) { var i = 0; delete arguments[i]; arguments[i] = 5; return a; }" +
          " function s() { return Array.prototype.slice.call(arguments).length; }" +
          " function p() { function q(x) { return x; } return q(arguments); }" +
          " function l(a) { var i = 0; arguments[0] = 3; return arguments[i]; }" +
          " function o() { function n() { var i = 0; return arguments[i]; } return n(1); }" +
          " var e = function (a) { var i = 0; arguments[0] = 1; return arguments[i]; };" +
          " var out = w(1) + ':' + d(1) + ':' + s(1, 2, 3) + ':' + p(4, 5).length + ':' + l(1) + ':' + o() + ':' + e(7);",
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a computed read with a default formal reads the unmapped object",
    () =>
      agreesWithNode(
        "function f(k = 0) { return arguments[k]; } var out = '' + f() + ':' + f(1, 4) + ':' + f(0, 9);",
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  // The call site publishes its extras whether or not the callee keeps its reader, so the publication is reserved
  // even when every callee body is its abort (main: `physical setup cannot be materialized` for the literal case).
  const demotedCallees =
    "function k(a) { var s = '1'; return '' + arguments[s]; }" +
    " function b(a) { var t = true; return '' + arguments[t]; }" +
    " function n(a) { var s = 'length'; return '' + arguments[s]; }" +
    " function o(a) { var i = 0; function inner() { var j = 0; return arguments[j]; }" +
    " return '' + arguments[i] + inner(7, 8); }" +
    " function p(a) { function inner() { return arguments[0]; } return '' + arguments[1] + inner(7); }";
  it(
    "an over-arity direct call to a callee whose body is its abort compiles",
    async () => {
      const key = (name: string) => `${name}: a computed arguments key must be a number or a dynamic value`;
      expect(
        await abortBodies(
          `${demotedCallees} var out = [k(4, 5), b(4, 5), n(1, 2), o(1, 2), p(1, 2)];`,
          runnerOptions(),
        ),
      ).toEqual(["k", "b", "n"].map(key)); // (#8151) o's and p's nested declarations build their own object
    },
    SLOW,
  );
  it.each(["k(4, 5)"])(
    "an over-arity call %s to such a callee ends at the run-time abort",
    (call) => abortsAtRunTime(`${demotedCallees} var out = ${call};`, runnerOptions()),
    SLOW,
  );

  /** The use of the innermost function's own arguments object. */
  const useOf = (source: string): string => {
    const file = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    let fn: ts.SignatureDeclaration | undefined;
    const find = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) fn = node;
      ts.forEachChild(node, find);
    };
    find(file);
    return ownArgumentsObjectUse(fn!);
  };

  it.each([
    ["a computed read in a declaration", "function f(k) { return arguments[k]; }", "indexed"],
    ["a computed read in a function expression", "var f = function (k) { return arguments[k]; };", "indexed"],
    ["a literal read in a function expression", "var f = function () { return arguments[1]; };", "indexed"],
    ["a computed write", "function f(k) { arguments[k] = 1; }", "other"],
    ["a computed compound write", "function f(k) { arguments[k] += 1; }", "other"],
    ["a computed increment", "function f(k) { arguments[k]++; }", "other"],
    ["a computed delete", "function f(k) { delete arguments[k]; }", "other"],
    ["a computed read beside a literal write", "function f(k) { arguments[0] = 1; return arguments[k]; }", "other"],
    ["a literal write in a function expression", "var f = function (a) { arguments[0] = 1; };", "other"],
    ["a computed callee", "function f(k) { return arguments[k](); }", "other"],
    ["a computed read with a default formal", "function f(k = 0) { return arguments[k]; }", "indexed"],
    ["a computed read in a nested declaration", "function g() { function f(k) { return arguments[k]; } }", "other"],
  ])("`arguments[k]` in %s", (_label, source, use) => {
    expect(useOf(source)).toBe(use);
  });
});
