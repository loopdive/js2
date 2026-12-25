// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9155 — Object.prototype's `__proto__` accessor on the Prepared path: its functions run in the program's built-in
// caller, on [[GetPrototypeOf]] and [[SetPrototypeOf]].
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  [
    "sets and reads an object's prototype",
    `var a = {}; var p = {q: 7};
a.__proto__ = p;
print(a.q);
print("" + (a.__proto__ === p) + (Object.getPrototypeOf(a) === p));`,
  ],
  [
    "checks receiver and value as the accessor's functions do",
    `function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var x = Object.preventExtensions({}); var y = {};
print(t(function () { x.__proto__ = y; }));
print(Object.getPrototypeOf(x) === Object.prototype);
print(t(function () { var n; n.__proto__; }) + t(function () { null.__proto__ = {}; }));
var a = {}; a.__proto__ = 5; print(a.__proto__ === Object.prototype);
a.__proto__ = null; print(a.__proto__ + typeof a.toString);
a.__proto__ = {k: 1}; print(a.__proto__.k + String(a.k) + Object.keys(a).join());
var f = function () {}; print(f.__proto__ === Function.prototype);
var c = {}; print(t(function () { c.__proto__ = Object.create(c); }));
print(Object.prototype.__proto__);
print([].__proto__ === Array.prototype);
print("s".__proto__ === String.prototype);
var s = "s"; s.__proto__ = {}; print(typeof s);`,
  ],
  [
    "is one property of Object.prototype, found through any key",
    `var d = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__");
print(typeof d.get + typeof d.set + d.enumerable + d.configurable + d.get.name + d.set.name + d.get.length + d.set.length);
var g = d.get; function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
print(t(function () { return g.call(undefined); }) + t(function () { return d.set.call(undefined, {}); }) + t(function () { return d.set.call(true, {}); }) );
print("" + ("__proto__" in {}) + Object.prototype.hasOwnProperty("__proto__") + ({}).hasOwnProperty("__proto__"));
var k = "__proto__"; var o = {}; o[k] = {w: 3}; print(o.w + String(o[k].w));
var lit = {__proto__: {m: 1}}; print(lit.m + String(lit.__proto__.m));
var own = {["__proto__"]: 4}; print(own.__proto__ + Object.keys(own).join());
var n = Object.create(null); n.__proto__ = 7; print(n.__proto__ + Object.keys(n).join());
print(delete Object.prototype.__proto__); print(({}).__proto__);`,
  ],
  [
    "asks a proxy's traps and links class prototypes",
    `var log = ""; var p = new Proxy({}, { getPrototypeOf: function () { log += "g"; return Array.prototype; }, setPrototypeOf: function () { log += "s"; return false; } });
print(p.__proto__ === Array.prototype); try { p.__proto__ = {}; } catch (e) { print(e.constructor.name); } print(log);
class A { m() { return 1; } } class B {} B.prototype.__proto__ = A.prototype; print(new B().m());
print(new B().__proto__ === B.prototype); print(new B().__proto__.__proto__ === A.prototype);`,
  ],
  [
    "reads primitives' and functions' prototypes, and an array's under another one",
    `function f(v) { return v.__proto__; }
var p; ({ __proto__: p } = {}); print(p === Object.prototype); var { __proto__: q } = []; print(q === Array.prototype);
print(f(1) === Number.prototype); print(f(f.call) === Function.prototype); print(f(TypeError) === Error);
print(f(Error.prototype) === Object.prototype); print(f(Object.create(null)));
function w(v) { v.__proto__ = null; return Object.getPrototypeOf(v) === null; } print(w(function () {}));
var a = [1, 2]; a.__proto__ = { get first() { return this[0]; } }; print(a.first + a.length + String(Array.isArray(a)));
try { for (var x of a) print(x); } catch (e) { print(e instanceof TypeError); }`,
  ],
  [
    "reaches a prototype that a literal's destructuring then reads",
    `({}).__proto__.q = 1; var { q } = {}; print(q);
({}).__proto__[0] = "h"; var [a] = [,]; print(a); function f() { const { r = 2, q } = { r: 3 }; return r + q; } print(f());
var P = [].__proto__; P[Symbol.iterator] = function* () { yield "x"; }; var [z] = [3]; print(z);`,
  ],
])("%s", (_label, source) => printsAsNode(source), 180_000);

// The realm holds the functions only where the source names the key: a key it builds is an abort, never "absent".
it.each([
  ["read", 'typeof Object; ({})["__pro" + "to__"];'],
  ["written", 'typeof Object; ({})["__pro" + "to__"] = null;'],
])(
  "stops where a built key is %s",
  (_access, source) =>
    abortsAtRunTime(
      source,
      runnerOptions(),
      "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold",
    ),
  180_000,
);
