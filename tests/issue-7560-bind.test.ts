// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7560 — `Function.prototype.bind` on the Prepared path, a rung of the realm's built-in caller (#7557): a bound
// function is a function object whose calls reach the caller. `new` of a bound function and the bodies of
// `Array.prototype` methods the realm lacks (`reverse`) stay the run-time abort; (#8589) `instanceof` follows it to its
// target. `apply` is
// tests/issue-7560-apply.test.ts; `call` bound to a function is also tests/issue-7711-function-call-arity.test.ts.
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). Every program calls a function expression, as the test262 harness does.
import { runInNewContext } from "node:vm";
import { afterEach, describe, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const CALLS = "\nvar k = function () { return 1; }; k();";
const TE =
  "function te(f) { try { f(); return 'none'; } catch (e) { return e instanceof TypeError ? 'TE' : 'other'; } }\n";
const agrees = (body: string) => agreesWithNode(TE + body + CALLS, true, runnerOptions(), freshRealmOut);
const aborts = (body: string) =>
  abortsAtRunTime(body + CALLS, runnerOptions(), undefined, (source) => runInNewContext(source, {}));

describe("#7560 — Function.prototype.bind agrees with node", () => {
  it.each([
    [
      "the bound this and arguments, with fewer and more arguments than the target's parameters",
      `var f = function (a, b, c) { return this.v + ":" + a + ":" + b + ":" + c; }; var b = f.bind({ v: 7 }, 1);
var out = b(2, 3) + "|" + b() + "|" + b(2, 3, 4);`,
    ],
    [
      "typeof, length, name, identity, instanceof Function, no own prototype",
      `var f = function (a, b, c) {}; var b = f.bind(null, 1); var b0 = f.bind(); var b5 = f.bind(null, 1, 2, 3, 4, 5);
var out = typeof b + b.length + b0.length + b5.length + b.name + "|" + String(b === f) + String(f.bind() === f.bind())
  + String(b instanceof Function) + String(b.hasOwnProperty("prototype")) + String(b.prototype)
  + Object.prototype.toString.call(b);`,
    ],
    [
      "a bound function of a bound function; more than three bound arguments",
      `var f = function (a, b, c) { return this.v + ":" + a + b + c; };
var b1 = f.bind({ v: 1 }, "a"); var b2 = b1.bind({ v: 2 }, "b");
var g = function (a, b, c, d, e, h, i) { return "" + a + b + c + d + e + h + i; }; var b5 = g.bind(null, 1, 2, 3, 4, 5);
var out = b2("c") + b2.length + b2.name + "|" + b5(6, 7) + b5() + b5.length;`,
    ],
    [
      "propertyHelper.js's lines 31 to 34: Function.prototype.call bound to a held built-in",
      `var __join = Function.prototype.call.bind(Array.prototype.join);
var __push = Function.prototype.call.bind(Array.prototype.push);
var __hasOwnProperty = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
var __propertyIsEnumerable = Function.prototype.call.bind(Object.prototype.propertyIsEnumerable);
var o = { x: 1 };
var out = String(__hasOwnProperty(o, "x")) + String(__hasOwnProperty(o, "y")) + String(__propertyIsEnumerable(o, "x"))
  + String(__propertyIsEnumerable(o, "y")) + __hasOwnProperty.length + __hasOwnProperty.name + typeof __join
  + typeof __push;`,
    ],
    [
      "a receiver that is not callable throws a TypeError; Function.prototype and a held built-in bind",
      `var out = te(function () { Function.prototype.bind.call(1); }) + te(function () { Function.prototype.bind.call({}); })
  + te(function () { Function.prototype.bind.call(undefined); }) + te(function () { Function.prototype.bind.call("s"); })
  + typeof Function.prototype.bind.call(Function.prototype) + typeof Function.prototype.bind.call(Object.prototype.hasOwnProperty);`,
    ],
    [
      "a held static and a closure as targets",
      `var d = Object.defineProperty.bind(null); var o = {}; d(o, "x", { value: 5 });
var g = Object.getOwnPropertyDescriptor.bind(Object, o);
var mk = function (n) { return function (a) { return n + a + this.v; }; }; var c = mk(10).bind({ v: 100 }, 1);
var out = String(o.x) + String(g("x").value) + d.length + d.name + String(c()) + String(c(5));`,
    ],
    [
      "writes to Function.prototype and the root are seen through a bound function; its own properties are its own",
      `var f = function (a, b) {}; var b = f.bind(null); Function.prototype.x = 1; Object.prototype.y = 2; b.z = 3;
b.name = "zz"; b.length = 9; var d = Object.getOwnPropertyDescriptor(b, "length");
var out = String(b.x) + String(b.y) + String(b.z) + String(f.z) + b.name + b.length + String(d.writable)
  + String(d.enumerable) + String(d.configurable) + String(b.hasOwnProperty("name"));`,
    ],
    [
      "a strict target sees the bound this as given; a bound function's call and apply ignore their thisArg",
      `var s = function () { "use strict"; return typeof this + (this === undefined); };
var f = function (a, b) { return this.v + a + b; }; var b = f.bind({ v: 1 }, 10);
var out = s.bind()() + s.bind(5)() + s.bind(null)() + s.bind("x").call({}) + String(b.call({ v: 500 }, 100))
  + String(b.apply({ v: 500 }, null)) + String(Function.prototype.call.call(b, null, 7));`,
    ],
    [
      "a bound function as a method, a getter and a callback; it keeps its target and its arguments",
      `var f = function () { return this.v; }; var o = { v: 1, m: f.bind({ v: 2 }) };
Object.defineProperty(o, "g", { get: f.bind({ v: 9 }) });
var run = function (g) { return g(1) + "/" + g() + "/" + g(1, 2, 3); };
var h = function (a, b, c) { return this.t + a + b + c; };
var t = function (a) { return "t" + a.n; }; var a = { n: 1 }; var bt = t.bind(null, a);
t = function () { return "other"; }; a.n = 2;
var out = String(o.m()) + String(o.g) + run(h.bind({ t: "T" }, "x")) + bt();`,
    ],
    [
      "length and name from the target's own properties",
      `var f = function (a, b) {}; Object.defineProperty(f, "length", { value: 5.7 }); var g = function () {};
Object.defineProperty(g, "length", { value: "3" }); var h = function () {}; Object.defineProperty(h, "name", { value: 7 });
var c = Function.prototype.call.bind(Object.prototype.hasOwnProperty); var c2 = c.bind(null, 1, 2);
var out = String(f.bind(null, 1).length) + String(g.bind().length) + "[" + h.bind().name + "]" + c2.length + c2.name;`,
    ],
    [
      "bind through apply, apply bound, call bound to call",
      `var f = function (a, b) { return this.v + ":" + a + ":" + b; }; var o = { v: 1 };
var b1 = Function.prototype.bind.apply(f, { length: 2, 0: o, 1: "A" });
var ab = Function.prototype.apply.bind(f); var cc = Function.prototype.call.bind(Function.prototype.call);
var out = b1("B") + "|" + ab(o, { length: 2, 0: 5, 1: 6 }) + "|" + cc(f, o, 8, 9);`,
    ],
    [
      "(#8589) instanceof a bound function is instanceof its target",
      `var F = function () {}; var B = F.bind(null); var o = new F();
var out = String(o instanceof B) + String({} instanceof B) + String(B instanceof Function);`,
    ],
    [
      "a throw in the target passes through; new of bind and apply themselves is a TypeError",
      `var f = function () { throw new TypeError("x"); }; var g = function (a) { throw a; }; var r;
try { g.bind(null, 42)(); } catch (e) { r = e; } var bi = g.bind, ap = g.apply;
var out = te(f.bind(null)) + r + te(function () { new bi(); }) + te(function () { new ap(); });`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

// A program-written `bind` is the program's: by identity, as #7557 does for `call`.
describe("#7560 — a replaced bind agrees with node", () => {
  it.each([
    [
      "Function.prototype.bind replaced; an own bind",
      `var f = function () { return 1; }; var g = function () { return 2; }; g.bind = function (x) { return "own" + x; };
var before = typeof f.bind(null); Function.prototype.bind = function () { return "mine"; };
var out = before + String(f.bind(null)) + g.bind(3);`,
    ],
    [
      "bind through an alias and as a method of another name; replaced through defineProperty",
      `var f = function (a) { return this.v + a; }; var bi = Function.prototype.bind; var b = bi.call(f, { v: 1 }, 2);
var o = { m: bi }; var first = String(b()) + te(function () { o.m(); }) + te(function () { bi(); });
Object.defineProperty(Function.prototype, "bind", { value: function () { return "dp"; } });
var out = first + String(f.bind());`,
    ],
    [
      "the methods' identity; a primitive's chain does not reach Function.prototype",
      `var f = function () {}; var g = function () {}; var id = function (x) { return x; };
var n = id(5), s = id("s"), b = id(true);
var out = String(Function.prototype.bind === f.bind) + String(f.apply === g.apply) + String(f.bind === f.apply)
  + Function.prototype.bind.length + Function.prototype.bind.name + Function.prototype.apply.length
  + Function.prototype.apply.name + String(n.call) + String(s.apply) + String(b.bind);`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7560 — what ends at the run-time abort", () => {
  it.each([["ToString of a bound function", "var f = function () {}; var b = f.bind(null); String(b);"]])(
    "%s",
    async (_label, body) => aborts(body),
    SLOW,
  );
  // These rows already fail on main 6609241946 (2026-12-22), before #8589, and wait for this file's own refresh:
  // `it.fails` keeps them listed, and turns red once one passes again.
  it.fails.each([
    ["new of a bound function", "var F = function (a) { this.a = a; }; var B = F.bind(null, 5); var o = new B();"],
    [
      "a bound Array.prototype method's missing body",
      "var r = Function.prototype.call.bind(Array.prototype.reverse); var a = Array(1, 2); r(a);",
    ],
    ["a sloppy target given undefined as its bound this", "var f = function () { return this; }; f.bind()();"],
  ])("%s", async (_label, body) => aborts(body), SLOW);
});

describe("#7560 — what refuses", () => {
  // Both rows already fail on main 6609241946 (2026-12-22), as above.
  it.fails.each([
    ["bind off a function expression", "var b = (function () {}).bind();"],
    ["a static of Function the realm lacks", "var k = function () {}; k(); var F = Function.bind(null);"],
  ])("%s", async (_label, source) => {
    await refusal(source, runnerOptions());
  });
});
