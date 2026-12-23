// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7560 — `Function.prototype.apply` on the Prepared path, a rung of the realm's built-in caller (#7557): its list is
// CreateListFromArrayLike, read through [[Get]] in index order. A String object as the list and a list above the
// limit are the run-time abort. `bind` is tests/issue-7560-bind.test.ts.
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). Every program but the third group's calls a function expression, as the
// test262 harness does.
import { runInNewContext } from "node:vm";
import { afterEach, describe, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const CALLS = "\nvar k = function () { return 1; }; k();";
const TE =
  "function te(f) { try { f(); return 'none'; } catch (e) { return e instanceof TypeError ? 'TE' : 'other'; } }\n";
const agrees = (body: string) => agreesWithNode(TE + body + CALLS, true, runnerOptions(), freshRealmOut);
const aborts = (body: string) =>
  abortsAtRunTime(body + CALLS, runnerOptions(), undefined, (source) => runInNewContext(source, {}));

describe("#7560 — Function.prototype.apply agrees with node", () => {
  it.each([
    [
      "no arguments for an absent, undefined, null or empty list; a primitive list is a TypeError",
      `var f = function (a) { return this.v + ":" + a; }; var o = { v: 1 };
var out = f.apply(o) + f.apply(o, undefined) + f.apply(o, null) + te(function () { f.apply(o, 1); })
  + te(function () { f.apply(o, "ab"); }) + te(function () { f.apply(o, true); }) + f.apply(o, new String(""));`,
    ],
    [
      "an array-like: holes, no length, more elements than parameters and than three",
      `var f = function (a, b, c) { return this.v + ":" + a + ":" + b + ":" + c; }; var o = { v: 1 };
var g = function (a, b, c, d, e, h, i) { return "" + a + b + c + d + e + h + i; };
var out = f.apply(o, { length: 2, 0: "x", 1: "y" }) + "|" + f.apply(o, { length: 3, 0: 1, 2: 3 }) + "|" + f.apply(o, { 0: 1 })
  + "|" + f.apply(o, { length: 5, 0: 1, 1: 2, 2: 3, 3: 4 }) + "|" + g.apply(null, { length: 7, 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7 });`,
    ],
    [
      "the length is read once, then the elements in order, through their getters",
      `var log = { s: "" }; var al = {};
Object.defineProperty(al, "length", { get: function () { log.s = log.s + "L"; return 2; } });
Object.defineProperty(al, "0", { get: function () { log.s = log.s + "0"; return "a"; } });
Object.defineProperty(al, "1", { get: function () { log.s = log.s + "1"; return "b"; } });
var f = function (a, b) { log.s = log.s + "F"; return a + b; };
var m = { length: 2, 1: "old" }; Object.defineProperty(m, "0", { get: function () { m[1] = "new"; m.length = 5; return "g"; } });
var h = function (a, b, c) { return String(a) + String(b) + String(c); };
var out = f.apply({}, al) + log.s + h.apply({}, m);`,
    ],
    [
      "a receiver that is not callable throws before the list is read",
      `var log = { s: "" }; var al = {}; var f = function () {};
Object.defineProperty(al, "length", { get: function () { log.s = log.s + "L"; return 0; } });
var o = {}; o.apply = f.apply;
var out = te(function () { Function.prototype.apply.call(1, null, al); }) + te(function () { o.apply({}, al); }) + "[" + log.s + "]";`,
    ],
    [
      "ToLength of the length",
      `var f = function (a, b) { return String(a) + String(b); };
var out = f.apply({}, { length: "abc", 0: 1 }) + f.apply({}, { length: true, 0: 1 }) + f.apply({}, { length: "1", 0: 1 })
  + f.apply({}, { length: -5, 0: 1 }) + f.apply({}, { length: 1.99, 0: 1, 1: 2 })
  + f.apply({}, { length: { valueOf: function () { return 2; } }, 0: 7, 1: 8 });`,
    ],
    [
      "a realm array, a function, Function.prototype and other objects as the list; an inherited index",
      `var f = function (a, b) { return String(a) + String(b); }; var a = new Array(2); a[0] = 1; a[1] = 2;
var g = function (x, y) {}; g[0] = "z"; var e = new Error("m"); e.length = 1; e[0] = "E";
var n = new Number(5); n.length = 1; n[0] = "N"; var first = f.apply(null, Function.prototype);
Object.prototype[1] = "P";
var out = first + f.apply(null, a) + f.apply(null, g) + f.apply(null, e) + f.apply(null, n) + f.apply(null, { length: 2, 0: "o" });`,
    ],
    [
      "Function.prototype.apply replaced; an own apply",
      `var f = function () { return 1; }; var g = function () { return 2; }; g.apply = function (t, l) { return "own" + l; };
var before = String(f.apply(null, null)); Function.prototype.apply = function () { return "mine"; };
var out = before + String(f.apply(null, null)) + g.apply(null, 3);`,
    ],
    [
      "held built-ins through apply; apply of call, call of apply, apply of apply",
      `var o = { x: 1 }; var h = Object.prototype.hasOwnProperty; var f = function (a, b) { return this.v + a + b; }; var t = { v: 1 };
var out = String(h.apply(o, { length: 1, 0: "x" })) + String(h.apply(o, { length: 1, 0: "y" }))
  + String(Object.prototype.toString.apply(o)) + te(function () { h.apply(undefined, { length: 1, 0: "x" }); })
  + String(Function.prototype.call.apply(f, { length: 3, 0: t, 1: 10, 2: 100 }))
  + String(Function.prototype.apply.call(f, t, { length: 2, 0: 20, 1: 200 }))
  + String(Function.prototype.apply.apply(f, { length: 2, 0: t, 1: { length: 1, 0: 5 } }));`,
    ],
    [
      "a strict callee sees thisArg as passed; a bound function through apply",
      `var s = function () { "use strict"; return typeof this + (this === undefined); };
var f = function (a, b, c) { return this.v + a + b + c; }; var b = f.bind({ v: "t" }, "A");
var c = Function.prototype.call.bind(Object.prototype.hasOwnProperty); var o = { x: 1 };
var out = s.apply() + s.apply(5) + s.apply(null, null) + s.apply("x", {}) + b.apply({ v: "no" }, { length: 2, 0: "B", 1: "C" })
  + String(c.apply(null, { length: 2, 0: o, 1: "x" }));`,
    ],
    [
      "a throw in the callee, in an element's getter and in the length's conversion passes through",
      `var f = function () { throw new TypeError("x"); }; var g = function () { throw 7; }; var k2 = function () { return 1; };
var r; try { g.apply(null, {}); } catch (e) { r = e; }
var al = { length: 2 }; Object.defineProperty(al, "0", { get: function () { throw new TypeError("g"); } });
var al2 = { length: { valueOf: function () { throw new TypeError("V"); } } };
var out = te(function () { f.apply(null, { length: 1 }); }) + r + te(function () { k2.apply(null, al); })
  + te(function () { k2.apply(null, al2); });`,
    ],
    [
      "a sloppy callee given null or no this gets the global object",
      `var f = function () { return this; }; var out = String(f.apply(null) === this) + (f.apply() === this);`,
    ],
    [
      "an Array.prototype method that changes its receiver",
      `var a = Array(1, 2); var out = String(Array.prototype.reverse.apply(a, { length: 0 }) === a) + a.join();`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

// The realm's built-in caller is then the program's one function value.
describe("#7560 — in a program without a source function", () => {
  it.each([
    [
      "a bound built-in",
      `var h = Function.prototype.call.bind(Object.prototype.hasOwnProperty); var o = { x: 1 };
var out = String(h(o, "x")) + String(h(o, "y")) + typeof h + h.name;`,
    ],
    [
      "a built-in through apply; bind and apply of a value that is not callable",
      `var o = { x: 1 }; var r = "";
try { o.bind(1); } catch (e) { r += e instanceof TypeError; }
try { Function.prototype.apply.call(o); } catch (e) { r += e instanceof TypeError; }
var out = String(Object.prototype.hasOwnProperty.apply(o, { length: 1, 0: "x" })) + r;`,
    ],
  ])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);
});

describe("#7560 — what ends at the run-time abort", () => {
  it.each([
    ["a String object as the list", 'var f = function () { return 1; }; f.apply({}, new String("xy"));'],
    ["a list longer than the limit", "var f = function () { return 1; }; f.apply({}, { length: 20000 });"],
  ])("%s", async (_label, body) => aborts(body), SLOW);
});
