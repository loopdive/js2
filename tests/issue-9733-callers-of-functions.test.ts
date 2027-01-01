// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9733) `f.caller` and `f.arguments` of a running function on the Prepared path. The specification leaves both to the
// engine and node's answers changed between versions, so each program has the lines that the proposal "legacy function
// reflection" gives it.
import { expect, it } from "vitest";
import { callerFrameEdits } from "../src/ir/functions/caller-frame-text.js";
import { analyzeSource } from "../src/checker/index.js";
import { checkerOracleOf } from "../src/checker/oracle.js";
import { prints } from "./helpers/prepared-print-agreement.js";

it("#9733 `caller` is the sloppy function that called, else null", () =>
  prints(
    `
    function g() { return g.caller; }
    function h() { return g(); }
    var strict = function () { "use strict"; return g(); };
    var object = { m() { return g(); }, get x() { return g(); } };
    class C { constructor() { this.c = g(); } }
    print(g.caller === null);
    print(h() === h);
    print(g() === null);
    print([strict(), object.m(), object.x, new C().c].join());
    print([1].map(function each() { return g() === each; }).join());
    print((() => g())() === null);
    print(g["caller"] === null);`,
    ["true", "true", "true", ",,,", "true", "true", "true"],
  ));

it("#9733 `arguments` is the object of the last call that runs", () =>
  prints(
    `
    function f(n) {
      if (n > 0) f(n - 1);
      return f.arguments === arguments && f.arguments[0] === n;
    }
    print(f.arguments === null);
    print(f(2));
    print(f.arguments === null);
    function thrower() { throw 1; }
    try { thrower(); } catch (e) {}
    print(thrower.arguments === null && thrower.caller === null);
    function strict() { "use strict"; }
    for (var key of [() => strict.caller, () => strict.arguments, () => function* () {}.caller])
      try { key(); print("no error"); } catch (e) { print(e instanceof TypeError); }`,
    ["true", "true", "true", "true", "true", "true", "true"],
  ));

it("#9733 reads of `caller` and `arguments` of other objects stay, and so do the texts of functions", () =>
  prints(
    `
    function f(a) { return f.caller; }
    var o = { caller: 1, arguments: 2, get: function () { return this.caller; } };
    print(o.caller + o.arguments + o.get());
    o.caller = 5; o.arguments++; delete o.get;
    print([o.caller, o.arguments, Object.keys(o).length].join());
    print(String(f));
    print([f.name, f.length, f.hasOwnProperty("caller")].join());
    try { null.caller; } catch (e) { print(e instanceof TypeError); }
    function own(arguments) { return arguments; }
    print(own(3));`,
    ["4", "5,3,2", "function f(a) { return f.caller; }", "f,1,true", "true", "3"],
  ));

it("#9733 a call of `caller` has the function as its receiver", () =>
  prints(
    `
    var lines = [];
    function outer(again) { if (again !== true) inner(); else lines.push(this === inner, arguments.length); }
    function inner() { arguments.callee.caller(true); inner["caller"](true, 2); }
    outer();
    print(lines.join());
    try { inner.caller(); } catch (e) { print(e instanceof TypeError); }
    class C { static caller() { return this === C; } }
    print(C.caller());`,
    ["true,1,true,2", "true", "true"],
  ));

it("#9733 `new` of a member called `caller`, and the order of a call's parts", () =>
  prints(
    `
    function F(v) { this.v = v; }
    var o = { caller: F, arguments: { G: F } }, log = [];
    print(new o.caller(3).v + new o.arguments.G(4).v);
    function f() { return f.caller; }
    print(f() === null);
    var p = { get caller() { log.push("get"); return function () { log.push("call"); }; } };
    p.caller(log.push("argument"));
    print(log.join());
    try { new (function () {}).caller(); } catch (e) { print(e instanceof TypeError); }`,
    ["7", "true", "get,argument,call", "true"],
  ));

it("#9733 a body of a directive alone, and a class that starts a function", () =>
  prints(
    `
    function s() { "use strict" }
    s();
    function empty() { /* nothing */ }
    empty();
    function f() { class C { m() { return C; } } var D = C; C = 1; return new D().m() === D && f.caller; }
    function g() { return f(); }
    print(g() === g);
    print(String(s));`,
    ["true", 'function s() { "use strict" }'],
  ));

it("#9733 a class's own `arguments` and `Function.prototype`'s", () =>
  prints(
    `
    class C { static get arguments() { return 4; } get arguments() { return 2; } }
    print([C.arguments, new C().arguments].join());
    try { Function.prototype.arguments; } catch (e) { print(e instanceof TypeError); }`,
    ["4,2", "true"],
  ));

it("#9733 a program with a `Function` text keeps `undefined`", () =>
  prints(
    `
    function f() { "use strict"; return g(); }
    function g() { return g.caller; }
    print(Function("return f();")() === undefined);`,
    ["true"],
  ));

it("#9733 the function of an eval's caller is the caller", () =>
  prints(
    `
    function inner() { return inner.caller; }
    function outer() { return eval("inner()"); }
    print(outer() === outer);
    print((0, eval)("inner()") === null);`,
    ["true", "true"],
  ));

it("#9733 a function whose name is written has itself as `callee`, and its arguments their iterator", () =>
  prints(
    `
    function f() { return arguments.callee; }
    var first = f;
    f = null;
    print(first() === first);
    function count() { return [...arguments].length + arguments[Symbol.iterator]().next().value; }
    print(count(4, 5));`,
    ["true", "6"],
  ));

it("#9733 a script that reads neither of a function pays nothing", () => {
  const { sourceFile, checker } = analyzeSource(
    "function f() { return arguments.length; } var o = { caller: 1 }; o.caller; f();",
    "test.js",
  );
  expect(callerFrameEdits(sourceFile, (name) => checkerOracleOf(checker).valueDeclarationOf(name))).toEqual([]);
});
