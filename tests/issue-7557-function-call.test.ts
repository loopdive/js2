// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7557 — `Function` as a realm value, `Function.prototype.call`, and built-ins called through values on the Prepared
// path. A built-in reached through a value (held in a variable, stored under another name, reached by `call`) is the
// dispatcher's built-in arm, which calls the realm's built-in caller: one identity ladder over the built-ins the realm
// may hold. `bind` and `apply` are #7560's (tests/issue-7560-bind.test.ts, tests/issue-7560-apply.test.ts); `Function(…)` is the eval lane's.
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). Every program calls a function expression, as the test262 harness does.
import { runInNewContext } from "node:vm";
import { describe, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const CALLS = "\nvar k = function () { return 1; }; k();";
const TE =
  "function te(f) { try { f(); return 'none'; } catch (e) { return e instanceof TypeError ? 'TE' : 'other'; } }\n";
const agrees = (body: string) => agreesWithNode(TE + body + CALLS, true, runnerOptions(), freshRealmOut);
const aborts = (body: string) =>
  abortsAtRunTime(body + CALLS, runnerOptions(), undefined, (source) => runInNewContext(source, {}));

describe("#7557 — Function as a realm value agrees with node", () => {
  it.each([
    [
      "typeof, identity, prototype, constructor, length, name",
      `var f = function () {}; var P = Function.prototype;
var out = typeof Function + typeof P + (P === Function.prototype) + (P.constructor === Function)
  + (f.constructor === Function) + Function.name + (P() === undefined) + Function.length;`,
    ],
    [
      "instanceof Function: source functions, closures, held built-ins, Function.prototype itself",
      `var f = function () {}; var mk = function () { return function () {}; }; var c = Function.prototype.call;
var d = Object.defineProperty;
var out = String(f instanceof Function) + String(mk() instanceof Function) + String(c instanceof Function)
  + String(d instanceof Function) + String(Function.prototype instanceof Function) + String(new f() instanceof Function)
  + String(({}) instanceof Function);`,
    ],
    [
      "writes to Function.prototype and the root are visible through functions",
      `var f = function () {}; Function.prototype.x = 1; Object.prototype.y = 2;
var out = String(f.x) + String(f.y) + String(f.hasOwnProperty("x"));`,
    ],
    [
      "source-function reads keep the receiver and distinguish a shadow from a live ancestor",
      `var f = function () {}; var P = Function.prototype; var log = "";
Object.defineProperty(P, "marker", { configurable: true, get: function () { log += this === f ? "p" : "?"; return 1; } });
var first = f.marker;
Object.defineProperty(f, "marker", { configurable: true, value: undefined });
var own = f.marker;
delete f.marker;
var inherited = f.marker;
Object.defineProperty(Object.prototype, "marker", { configurable: true, get: function () { log += this === f ? "o" : "?"; return 2; } });
delete P.marker;
var ancestor = f.marker;
var out = String(first) + "|" + String(own) + "|" + String(inherited) + "|" + String(ancestor) + "|" + log;`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7557 — Function.prototype.call agrees with node", () => {
  it.each([
    [
      "a source function: this, arguments, none, more than its parameters",
      `var f = function (a, b) { return this.v + ":" + a + ":" + b; }; var o = { v: 7 };
var out = f.call(o, 1, 2) + "|" + f.call(o) + "|" + f.call(o, 1, 2, 3);`,
    ],
    [
      "a strict callee sees thisArg as passed",
      `var s = function () { "use strict"; return typeof this + (this === undefined); };
var out = s.call() + s.call(undefined) + s.call(5) + s.call(null);`,
    ],
    [
      "call held as a value, call of call, a non-callable receiver",
      `var f = function (a) { return this.v + a; }; var c = Function.prototype.call;
var out = String(c.call(f, { v: 1 }, 2)) + String(Function.prototype.call.call(f, { v: 3 }, 4))
  + te(function () { Function.prototype.call.call(1); }) + te(function () { c.call(7); });`,
    ],
    [
      "Object.prototype methods through call, with any this",
      `var o = { x: 1 }; var h = Object.prototype.hasOwnProperty;
var out = String(h.call(o, "x")) + String(h.call(o, "y")) + String(Object.prototype.propertyIsEnumerable.call(o, "x"))
  + te(function () { h.call(undefined, "x"); }) + te(function () { h("x"); });`,
    ],
    [
      "String indexOf preserves identity, overrides, UTF-16 offsets and coercion order",
      `var trace = "";
var find = String.prototype.indexOf;
var receiver = { toString: function () { trace += "r"; return "a😀ab"; } };
var search = { toString: function () { trace += "s"; return "ab"; } };
var start = { valueOf: function () { trace += "p"; return 1.9; } };
var first = find.call(receiver, search, start);
var direct = "undefined".indexOf() + "abc".indexOf("", Infinity);
var nullish = te(function () { find.call(null, search, start); });
String.prototype.indexOf = function () { return 99; };
var out = first + "|" + direct + "|" + trace + "|" + nullish + "|" +
  "x".indexOf("y") + "|" + find.call("x", "y");`,
    ],
    [
      "an own call property, a replaced Function.prototype.call",
      `var f = function () { return 3; }; f.call = function () { return 9; };
var h = function () { return 4; }; var g = function () { return "g" + (this === h); };
var before = String(f.call()) + String(h.call());
Function.prototype.call = g;
var out = before + h.call(1);`,
    ],
    [
      "a closure, a held static and a static passed on, through call",
      `var mk = function (n) { return function (a) { return this.v + n + a; }; };
var d = Object.defineProperty, o = {}; d.call(7, o, "x", { value: 5 });
var ap = function (fn, t) { return fn.call(null, t, "x"); };
var out = String(mk(1).call({ v: 2 }, 3)) + String(o.x) + String(ap(Object.getOwnPropertyDescriptor, o).value);`,
    ],
    [
      "the conversion methods, the object tag and Array.isArray through call",
      `var v = Number.prototype.valueOf, t = Object.prototype.toString;
var out = String(v.call(5)) + te(function () { v.call("s"); }) + String.prototype.toString.call("q")
  + Error.prototype.toString.call(new TypeError("m")) + te(function () { Error.prototype.toString.call(1); })
  + t.call(1) + t.call(undefined) + String(Array.isArray.call(null, Array(1))) + String(Array.isArray.call(1, 1));`,
    ],
    [
      "thisArg and the arguments are evaluated in order, before a non-callable throws",
      `var s = ""; var f = function (a, b) { return a + b; };
var r = f.call((s += "t", {}), (s += "a", 1), (s += "b", 2));
try { Function.prototype.call.call(1, (s += "c", 2)); } catch (e) { s += "T"; }
var o = {}; o.m = 7; try { o.m(s += "d"); } catch (e) { s += "U"; }
var out = r + s;`,
    ],
    [
      "call's own call, a function's call called, an object's own call method",
      `var c = Function.prototype.call; c.call = function () { return "own"; };
var f = function () { return "f"; }, g = function () { return "g"; };
var o = { call: function (a) { return this === o ? a : 0; } };
var out = String(c.call(f)) + f.call() + f.call.call(g) + String(o.call(4)) + typeof ({}).call;`,
    ],
    // (#8523) It ended at the run-time abort while the shared caller did not know the key.
    [
      "an own-property query of Function.prototype through call",
      `var f = function () {}, has = Object.prototype.hasOwnProperty;
var out = String(has.call(Function.prototype, "call")) + has.call(Function.prototype, "added") + has.call(f, "call");`,
    ],
    [
      "a primitive's call is undefined; calling a non-callable throws",
      `var id = function (x) { return x; }; var n = id(5), s = id("s"); var o = {}; o.valueOf = 7;
var out = String(n.call) + String(s.call) + te(function () { s.call(); }) + te(function () { o.valueOf(); });`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

// A program-written `call` is the program's: by identity, never the folded answer.
describe("#7557 — a replaced Function.prototype.call agrees with node", () => {
  it.each([
    [
      "through an alias",
      'var f = function () { return 1; }; var P = Function.prototype; P.call = function () { return "r"; };\nvar out = String(f.call());',
    ],
    [
      "through a parameter",
      `var w = function (x) { x.call = function () { return "r"; }; }; var f = function () { return 1; };
w(Function.prototype);
var out = String(f.call());`,
    ],
    [
      "through defineProperty, then a spelled built-in's call",
      `Object.defineProperty(Function.prototype, "call", { value: function () { return "r"; } });
var out = String(Object.prototype.hasOwnProperty.call({ x: 1 }, "x"));`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7557 — a built-in under another name or as a constructor agrees with node", () => {
  it.each([
    [
      "a static called as a method of another name",
      `var p = { f: Object.defineProperty }, o = {}; p.f(o, "x", { value: 1 });
var out = String(o.x) + String(Object.prototype.hasOwnProperty.call(o, "x"));`,
    ],
    [
      "a wrapper method under another name: wrong receiver and right receiver",
      `var o = {}; o.myValueOf = Number.prototype.valueOf; var n = new Number(5); n.myValueOf = Number.prototype.valueOf;
var out = te(function () { o.myValueOf(); }) + String(n.myValueOf());`,
    ],
    [
      "an Object.prototype method under another name",
      'var o = { x: 1 }; o.h = Object.prototype.hasOwnProperty;\nvar out = String(o.h("x")) + String(o.h("h")) + String(o.h("y"));',
    ],
    [
      "Array.isArray under another name",
      "var n = new Number(1); n.isA = Array.isArray; var out = String(n.isA(5)) + String(n.isA(Array(1, 2)));",
    ],
    [
      "new of a held built-in that has no [[Construct]]",
      `var c = Function.prototype.call, P = Function.prototype, d = Object.defineProperty, h = ({}).hasOwnProperty;
var out = te(function () { new c(); }) + te(function () { new P(); }) + te(function () { new d(); })
  + te(function () { new h(); });`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

// Without a source function the realm's built-in caller is the program's one function value, where the source reads a
// built-in as a value; a program that reads none has no dispatcher.
describe("#7557 — in a program without a source function", () => {
  it.each([
    [
      "Function, Function.prototype and call as values",
      `var c = Function.prototype.call;
var out = typeof c + typeof Function + (Function.prototype.constructor === Function) + (c instanceof Function)
  + (Function.prototype instanceof Function) + (({}) instanceof Function);`,
    ],
    [
      "a static and a wrapper method under another name",
      `var o = {}; o.f = Object.defineProperty; o.f(o, "x", { value: 1 }); o.myValueOf = Number.prototype.valueOf;
var out = String(o.x); try { o.myValueOf(); } catch (e) { out += e instanceof TypeError; }`,
    ],
    [
      "a built-in method read as a value, called through call and through a variable",
      `var o = { x: 1 }; var h = o.hasOwnProperty; var w = new Number(3); var v = Number.prototype.valueOf;
var out = String(Object.prototype.hasOwnProperty.call(o, "x")) + String(h.call(o, "y")) + String(v.call(w))
  + typeof h + String(h === Object.prototype.hasOwnProperty);`,
    ],
    [
      "methods only called under their own names (no caller)",
      `var w = new Number(3); var o = { a: 1 };
var out = String(w.valueOf()) + String(o.hasOwnProperty("a")) + w.toString();`,
    ],
  ])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);

  it("refuses a call of a value that is not callable where no value is a function", async () => {
    await refusal(
      "var n = {}, r; n.valueOf = 7; try { n.valueOf(); } catch (e) { r = e instanceof TypeError; }",
      runnerOptions(),
    );
  });
});

// On the #7580 base that holds #7574's rule for a function's ToPrimitive, #7350's radix and the literal `Function`.
describe("#7557 — onto #7580 agrees with node", () => {
  it.each([
    [
      "Array.prototype.reverse reached by call mutates and returns the receiver",
      'var a = Array(1, 2); var out = String(Array.prototype.reverse.call(a) === a) + ":" + a[0] + ":" + a[1];',
    ],
    ["a call of Function.prototype by name", "var out = typeof Function.prototype(1);"],
    [
      "a function's ToString where only the root's toString is written (never the root's answer)",
      'var P = Function.prototype; Object.prototype.toString = function () { return "R"; }; var f = function () {}; var out = String(f);',
    ],
    [
      "Function.prototype.toString has the standard metadata and preserves exact source",
      "var t=Function.prototype.toString, f=function /* exact */ () {}; var out=t.name + t.length + typeof t.prototype + t.call(f) + f.toString();",
    ],
    [
      "Function.prototype.toString checks proxy callability without reading handler properties",
      "var p=new Proxy({}, {get:function(){throw 42;}}); var out=te(function(){Function.prototype.toString.call(p);});",
    ],
    [
      "Function.prototype.toString rejects non-callable receivers",
      "var t=Function.prototype.toString; var out=te(function(){t.call(null);}) + te(function(){t.call({});}) + te(function(){t.call(undefined);});",
    ],
    [
      "a saved Function.prototype.toString keeps its identity after replacement",
      'var f=() => 5, t=Function.prototype.toString; Function.prototype.toString=function(){return "replaced";}; var out=t.call(f)+":"+f.toString();',
    ],
    [
      "a toString written on Function.prototype answers every function, where the root holds its own",
      `Function.prototype.toString = function () { return "X"; }; var R = Object.prototype;
var f = function () {}; var mk = function () { return function () {}; }; var g = function () {};
g.toString = function () { return "own"; };
var out = String(f) + ("" + mk()) + (f + 1) + String(Object.prototype.hasOwnProperty) + String(Function.prototype)
  + String(g);`,
    ],
    [
      "a toString written on Function.prototype and one on the root",
      `Function.prototype.toString = function () { return "X"; }; Object.prototype.toString = function () { return "R"; };
var f = function () {}; var out = String(f) + String({});`,
    ],
    [
      "a toString on Function.prototype that is not callable",
      `var R = Object.prototype; Function.prototype.toString = 5; var f = function () {};
var out = te(function () { String(f); });`,
    ],
    [
      "Object.prototype.valueOf boxes a primitive this and throws for undefined and null",
      `var v = Object.prototype.valueOf; var a = v.call(9), b = v.call("hi"), c = Object.prototype.valueOf.call(false);
var out = typeof a + typeof b + typeof c + (a.valueOf() === 9) + (b.valueOf() === "hi") + (c.valueOf() === false)
  + (a instanceof Number) + (b instanceof String) + (c instanceof Boolean) + te(function () { v.call(null); })
  + te(function () { v.call(undefined); }) + te(function () { v(); });`,
    ],
    [
      "Object.prototype.valueOf read off an object, by name and by a string-literal key",
      `var v = ({}).valueOf, w = ({})["valueOf"];
var out = typeof v + (v === Object.prototype.valueOf) + (w === v) + typeof w.call(true) + (v.call(7) + 1);`,
    ],
    [
      "Number.prototype.toString under another name, with a radix",
      `var n = new Number(255); n.foo = Number.prototype.toString; var m = new Number(-255); m.foo = n.foo;
var out = n.foo(16) + "|" + n.foo() + "|" + n.foo(2) + "|" + n.foo(36) + "|" + m.foo(16) + "|"
  + Number.prototype.toString.call(255, 16);`,
    ],
    [
      "a Number object whose valueOf is a wrapper's toString",
      `var n = new Number(7); n.valueOf = Number.prototype.toString; var b = new Number(7);
b.valueOf = Boolean.prototype.toString; var out = (n + 1) + te(function () { return b + 1; });`,
    ],
    [
      "String.prototype.trim through a value",
      `var tr = String.prototype.trim; var s = new String(" a "); s.foo = s.trim;
var out = "[" + tr.call(" b ") + "]" + te(function () { tr.call(undefined); }) + "[" + s.foo() + "]";`,
    ],
    [
      "a literal Function site beside Function as a value",
      `var g = Function("return 1"); var h = new Function("return 2");
var out = String(g()) + h() + typeof Function + (g instanceof Function) + (h.constructor === Function);`,
    ],
    [
      "an Array.prototype method that changes its receiver, and Function.prototype called by name",
      `var a = Array(1, 2); var out = String(Array.prototype.reverse.call(a) === a) + a.join() + Function.prototype(1);`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7557 — what ends at the run-time abort", () => {
  it.each([
    [
      "a run-time radix outside 2 to 36",
      "var n = new Number(255); n.foo = Number.prototype.toString; try { n.foo(37); } catch (e) {}",
    ],
    // (#7737) A sloppy callee's undefined or primitive receiver is the global object or ToObject's wrapper now.
    [
      "the object tag through a replaced Function.prototype.call",
      'var g = function () { return "g"; }; Function.prototype.call = g;\nvar v = g(); Object.prototype.toString.call(v);',
    ],
    [
      "the object tag through an own call of the method, defined under a computed key",
      `var v = {}, k = "ca"; Object.defineProperty(Object.prototype.toString, k + "ll", { value: function () {} });
Object.prototype.toString.call(v);`,
    ],
    [
      "an object made from a constructor whose prototype is a function",
      "var g = function () {}; var F = function () {}; F.prototype = g; var o = new F(); var x = o.bind;",
    ],
  ])("%s", async (_label, body) => aborts(body), SLOW);
});

it(
  "forwards the fixed arguments and keeps the method selected before an argument changes it",
  async () => {
    await agreesWithNode(
      `
      function target(a) { "use strict"; return typeof this + ":" + this + ":" + arguments.length + ":" + arguments[1]; }
      function change() { target.call = function () { return this === target ? "replaced" : "wrong"; }; return 9; }
      function run(f) { return f.call(3, 5, change()); }
      var out = run(target) + "/" + run(target);
    `,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  SLOW,
);
