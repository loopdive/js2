// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7562 — `arguments.length` through the strict Prepared entry, as an original-harness script compiles it. A function
// that reads its own `arguments.length` takes the count the dispatcher installed or a direct call published; each
// accepted program runs twice against node: its answer returns, a wrong one throws. A use the path does not build
// ends at the run-time abort or refuses, never at a wrong value.
import { afterEach, describe, expect, it, vi } from "vitest";
import { materializesStableArguments, ownArgumentsObjectUse } from "../src/ir/analysis/ast-scope.js";
import { ts } from "../src/ts-api.js";
import { abortsAtRunTime, agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

describe("#7562 — arguments.length", () => {
  it.each([
    [
      "through a value and as a method: fewer, equal and more arguments than formals, 0 and 20",
      "function f(a, b) { return arguments.length; } var g = f; var o = { m: f };" +
        " var out = g() + ',' + g(1) + ',' + g(1, 2) + ',' + g(1, 2, 3) + ',' + o.m(1, 2, 3, 4, 5) + ','" +
        " + g(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20);",
    ],
    [
      "a nested function expression's own arguments",
      "function f(a) { return (function () { return arguments.length; })(1, 2, 3); } var g = f; var out = String(f(1));",
    ],
    [
      "a function expression inside a function with a parameter `arguments`",
      "function p(arguments) { var q = function (b) { return arguments.length; }; return '' + q(1); } var g = p; var out = g(5, 6);",
    ],
    [
      "a function expression inside a block with `let arguments`",
      "function p(a) { if (a) { let arguments = 'abcde'; var q = function (b) { return arguments.length; };" +
        " return '' + q(1); } return ''; } var g = p; var out = g(1, 2);",
    ],
    [
      "a nested function declaration inside a function with a parameter `arguments`, called as a method",
      "function p(arguments) { function q(b) { return arguments.length; } var o = { m: q }; return '' + o.m(1); }" +
        " var g = p; var out = g(5, 6);",
    ],
    ["a getter's arguments (#8464)", "var o = { get x() { return arguments.length; } }; var out = String(o.x);"],
    [
      "a `var arguments` without initializer",
      "function f(a) { var arguments; return arguments.length; } var g = f; var out = String(g(1, 2));",
    ],
    [
      "a `var arguments` read before it",
      "function f() { return arguments.length; var arguments; } var g = f; var out = String(g(1, 2));",
    ],
    [
      "a function expression's `var arguments`",
      "var g = function (a) { var arguments; return arguments.length; }; var out = String(g(1, 2));",
    ],
    // (#8269) A `var` or a plain `=` rebinds the object the entry builds.
    [
      "a `var arguments` then assigned",
      "function f(a) { var arguments; arguments = 5; return arguments; } var g = f; var out = '' + g();",
    ],
    [
      "a `var arguments` with initializer in a block, read after it",
      "function f(a) { if (a) { var arguments = 4; } return arguments.length; } var g = f; var out = '' + g(1, 2) + g(0, 2);",
    ],
    [
      "an assignment to `arguments`",
      "function f(a) { arguments = 5; return arguments.length; } var g = f; var out = '' + g(1, 2);",
    ],
    [
      "mapped and strict indexed reads after reassignment, including missing and explicit undefined",
      "function f(a) { a = 9; return arguments[0]; } function strictRead(a) { 'use strict'; a = 9; return arguments['0']; }" +
        " var g = f, h = strictRead; var out = '' + f(2, 3) + ':' + g() + ':' + g(undefined) + ':' + h(2) + ':' + h();",
    ],
    [
      "indexed stores share supplied sloppy parameters and keep omitted or strict positions independent",
      "var calls = 0; function next() { return ++calls; }" +
        " function f(a) { var n = (arguments[0] = next()); var before = a; a = 7; return '' + n + ':' + before + ':' + arguments[0] + ':' + arguments.length; }" +
        " function s(a) { 'use strict'; arguments[0] = next(); a = 8; return '' + a + ':' + arguments[0]; }" +
        " var g = f, h = s; var out = f() + '/' + g(undefined) + '/' + h(4) + '/' + s() + '/' + calls;",
    ],
    [
      "each strict invocation keeps its indexed writes across a recursive call",
      "function f(a) { 'use strict'; var before = arguments[0]; arguments[0] = 6;" +
        " if (a === 4) { arguments[0] = 5; var inner = f(8); return before + ':' + inner + ':' + arguments[0]; }" +
        " return '' + before + ':' + arguments[0]; } var g = f; var out = g(4) + '/' + f();",
    ],
    [
      "a closure observes the mapped parameter after an indexed store",
      "function f(a) { function read() { return a; } var before = read(); arguments[0] = 9;" +
        " return '' + before + ':' + read(); } var g = f; var out = f(3) + '/' + g();",
    ],
    [
      "indexed deletion detaches the parameter mapping before recreating the property",
      "function f(a) { var ok = delete (arguments[0]); var gone = typeof arguments[0];" +
        " arguments[0] = 9; var old = a; a = 8; return '' + ok + ':' + gone + ':' + old + ':' + arguments[0] + ':' + arguments.length; }" +
        " function s(a) { 'use strict'; delete arguments[0]; return '' + a + ':' + typeof arguments[0]; }" +
        " var g = f; var out = f(3) + '/' + g() + '/' + s(4);",
    ],
    [
      "direct extra arguments with no function values in the program",
      "var n = 0; function next() { return ++n; } function f() { 'use strict'; return '' + arguments[1] + ':' + arguments.length; }" +
        " var out = f(next(), next()) + '/' + f(next()) + '/' + f() + '/' + n;",
    ],
    [
      "direct and dispatched extra arguments survive intervening calls and indexed mutations",
      "var seen = 0; function next() { return ++seen; } var count = function () { return arguments.length; };" +
        " function f(a) { var n = count(4, 5); var x = arguments[1]; var y = arguments[2];" +
        " delete arguments[1]; arguments[2] = 9; return '' + n + ':' + x + ':' + y + ':' + typeof arguments[1] + ':' + arguments[2] + ':' + arguments.length; }" +
        " var g = f; var out = f(next(), next(), next()) + '/' + g(next(), next(), next()) + '/' + g(0) + '/' + seen;",
    ],
    [
      "literal bracket length through direct and indirect calls",
      "function f(a) { return arguments['length']; } var g = f; var out = '' + f(1, 2, 3) + g();",
    ],
    [
      "an unused arguments initializer still runs before a nested reader",
      "var seen = 0; function f() { var arguments = ++seen; return (function () { return arguments.length; })(3, 4); }" +
        " var out = String(f()) + ',' + seen;",
    ],
    [
      "direct calls with fewer and equal arguments, strict and sloppy",
      "function f(a, b) { return arguments.length; } function s(a, b) { 'use strict'; return arguments.length; }" +
        " var keep = f; var out = '' + f() + f(1) + f(1, 2) + s(1) + s(1, 2);",
    ],
    [
      "only direct calls with missing, exact and extra arguments, including side effects",
      "var effects = 0; function extra() { effects++; return effects; }" +
        " function f(a, b) { return arguments.length; } f(1, 2);" +
        " var out = '' + f() + f(1) + f(1, 2) + f(1, 2, extra()) + effects;",
    ],
    [
      // The dispatcher enters `h` with its count (2) and one extra installed; `h`'s direct call must replace both.
      "a direct call from a function the dispatcher entered with more arguments",
      "function f(a) { return arguments.length; } function h(x, y) { return f(9); } var hv = h;" +
        " var out = '' + hv(1, 2, 3) + hv();",
    ],
    [
      "recursion, and a count read after the call returned",
      "function r(n, m) { if (n === 0) return arguments.length; return r(n - 1); }" +
        " function c(a) { var n = arguments.length; return function () { return n; }; } var g = r, k = c;" +
        " var out = '' + g(3, 5, 6) + r(0, 1) + k(1, 2)() + c()();",
    ],
    [
      "`arguments` shadowed by a parameter and by a catch binding, and dead code naming it",
      "function p(arguments) { return arguments; } function d(a) { if (false) { arguments.length; } return 1; }" +
        " function c(a) { var n; try { throw { length: 9 }; } catch (arguments) { n = arguments.length; }" +
        " return n + ',' + arguments.length; } var g = p, e = d, h = c;" +
        " var out = String(p(4)) + g(4, 5) + (d(4) + e(5, 6)) + h(1, 2);",
    ],
    [
      "`arguments` as a property name, an object-literal key and a label",
      "function f(a) { return a.arguments; } function k(a) { var o = { arguments: 1 }; return o.arguments + a; }" +
        " function l(a) { arguments: for (;;) { break arguments; } return a; } var g = f, h = k, m = l;" +
        " var out = '' + g({ arguments: 7 }) + h(2) + m(3);",
    ],
    [
      "count reads inside an object literal, a call argument, an addition, a negation and `typeof`",
      "function f(a) { return { n: arguments.length }.n + ',' + String(arguments.length) + ',' + (arguments.length + 1)" +
        " + ',' + -arguments.length + ',' + typeof arguments.length; } var g = f; var out = g(1, 2);",
    ],
  ])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

  it.each([
    ["an arrow's inherited arguments", "function f(a) { return (() => arguments.length)(); } var g = f; g(1, 2);"],
    [
      "an absent index with an inherited property",
      "function f(a) { return arguments[0]; } var g = f; Object.prototype[0] = 42;" +
        " try { g(); } finally { delete Object.prototype[0]; }",
    ],
    [
      "a for-head `var arguments`",
      "function f(a) { for (var arguments in { x: 1 }) {} return arguments; } var g = f; g(1);",
    ],
    // A non-arrow function's own `arguments` hides every outer binding of that name.
    [
      "three levels deep, constructed with `new`",
      "function p(arguments) { var q = function () { var C = function (c) { this.n = arguments.length; };" +
        " return new C(1, 2, 3).n; }; return '' + q(); } var g = p; g(5);",
    ],
    [
      "a read inside `with`",
      "function f(o) { with (o) { return arguments.length; } } var g = f; g({ arguments: 'abc' });",
    ],
  ])("%s ends at the run-time abort", (_label, source) => abortsAtRunTime(source, runnerOptions()), SLOW);

  it.each([["an arrow's arguments in a getter", "var o = { get x() { return (() => arguments.length)(); } }; o.x;"]])(
    "%s refuses",
    async (_label, source) => {
      expect(await refusal(source, runnerOptions())).not.toBe("");
    },
    SLOW,
  );

  /** `f`'s use of its own arguments object; the question is lexical, as the path asks it of the source. */
  const useOfF = (source: string): string => {
    const file = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    return ownArgumentsObjectUse(file.statements.find(ts.isFunctionDeclaration)!);
  };

  it.each([
    ["a read of a declared position", "function f(a) { return arguments.length + arguments[0]; }", "indexed"],
    ["a read of an extra position", "function f(a) { return arguments[1]; }", "indexed"],
    ["an indexed call that observes the receiver", "function f(a) { return (arguments[0])(); }", "other"],
    ["a duplicate parameter", "function f(a, a) { return arguments[0]; }", "other"],
    ["an arrow reading an outer position", "function f(a) { return (() => arguments[0])(); }", "other"],
    ["a binding default", "function f(o) { var { n = arguments.length } = o; return n; }", "length"],
    ["a bracket length assignment", "function f() { arguments['length'] = 1; }", "other"],
    // (#7717) A run-time key is a read of a position too.
    ["an evaluated key", "function f(k) { return arguments[k]; }", "indexed"],
    ["an array literal", "function f() { return [arguments.length]; }", "length"],
    ["an object literal", "function f() { return { n: arguments.length }; }", "length"],
    ["an array literal on an assignment's right", "function f() { var x; x = [arguments.length]; }", "length"],
    ["an array destructuring target", "function f() { [arguments.length] = [5]; }", "other"],
    ["an object destructuring target", "function f() { ({ n: arguments.length } = { n: 5 }); }", "other"],
    ["a spread destructuring target", "function f() { [...arguments.length] = [5]; }", "other"],
    ["a for-of destructuring head", "function f() { for ([arguments.length] of [[5]]); }", "other"],
    // Annex B.3.3: once the block has run, the sloppy block function replaces the binding (node: `f(1, 2)` is 0).
    [
      "a function with a block function named `arguments`",
      "function f() { { function arguments() {} } return arguments.length; }",
      "none",
    ],
    [
      "a function with a nested block function named `arguments`",
      "function f(a) { if (a) { function arguments() {} } return arguments.length; }",
      "none",
    ],
  ])("`arguments.length` in %s", (_label, source, use) => {
    expect(useOfF(source)).toBe(use);
  });
});

describe("#7562 — first-class arguments with zero formals", () => {
  it.each([
    [
      "a destructured binding named arguments reads the supplied property",
      "function p({arguments}){return arguments;} var g=p;var out=String(g({arguments:7}))+':'+typeof g({});",
    ],
    [
      "an inner ordinary function writes its own length without changing the enclosing parameter named arguments",
      "function p(arguments) { var q = function() { arguments.length=7;return arguments.length; };return q() + ':' + arguments.length; }" +
        "var g=p;var out=g('abc');",
    ],
    [
      "fresh invocations keep their exact arguments across nested calls",
      "var f=function(){return arguments;}; var outer=function(){var a=arguments;var b=f(5,undefined);" +
        "return a!==b && a[0]===7 && b.length===2 && Object.prototype.hasOwnProperty.call(b,'1') && !Object.prototype.hasOwnProperty.call(b,'2');};" +
        "var out=String(outer(7))+'/'+typeof f()+'/'+Object.prototype.toString.call(f());",
    ],
    [
      "indices, length and sloppy callee have ordinary descriptors, including on construction",
      "var F=function(){return arguments;};var a=new F(3);var d=Object.getOwnPropertyDescriptor(a,'0');" +
        "var l=Object.getOwnPropertyDescriptor(a,'length');var c=Object.getOwnPropertyDescriptor(a,'callee');" +
        "var out=String(d.value===3 && d.enumerable && d.writable && d.configurable && l.value===1 && !l.enumerable && l.writable && l.configurable && c.value===F && !c.enumerable && c.writable && c.configurable);",
    ],
    [
      "deleting an index on entry detaches that parameter even if the arguments object and a closure escape",
      "var f=function(a,b){delete arguments[0];var obj=arguments;return {args:obj,read:function(){return a;}};};" +
        "var pair=f(3,5);pair.args[0]=17;var out=String(pair.read())+':'+pair.args[1]+':'+pair.args.length;",
    ],
    [
      "strict callee shares a throwing accessor and ordinary element mutation preserves identity",
      "var f=function(){'use strict';var a=arguments;arguments.length=4;delete a[0];return arguments;};var a=f(1);" +
        "var d=Object.getOwnPropertyDescriptor(a,'callee');var caught=false;try{a.callee;}catch(e){caught=e instanceof TypeError;}" +
        "var out=String(caught && d.get===d.set && !d.enumerable && !d.configurable && a.length===4 && !Object.prototype.hasOwnProperty.call(a,'0'));",
    ],
  ])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);
  it.each([
    "(a){return a+arguments;}",
    "(a,b){delete arguments[0];return b+arguments;}",
    "(a){if(false)delete arguments[0];return a+arguments;}",
    "(a){arguments[0]=9;delete arguments[0];return a+arguments;}",
    "(a,a){delete arguments[0];return a+arguments;}",
    "(a){var g=function(){return a;};return arguments;}",
    "(a){function a(){}return arguments;}",
    "(a){(function(){eval('a=5');})();return arguments;}",
    "(){return ()=>arguments;}",
    "(){(eval)('arguments=1');return arguments;}",
    "(){with({}){return arguments;}}",
  ])("keeps a binding needing a parameter map, dynamic lookup or capture outside this representation (%s)", (body) => {
    const source = ts.createSourceFile(
      "excluded.js",
      "(function" + body + ")",
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const expression = (source.statements[0] as ts.ExpressionStatement).expression as ts.ParenthesizedExpression;
    expect(materializesStableArguments(expression.expression)).toBe(false);
  });
});
