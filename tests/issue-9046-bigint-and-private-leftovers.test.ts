// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9046 — a BigInt's `toJSON`, BigInt literals as property names, any assignment target as a for-in head, and private
// elements of an object that is not extensible.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const TO_JSON = `
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var out = [
  attempt(function () { return JSON.stringify(1n); }),
  attempt(function () { BigInt.prototype.toJSON = function (k) { "use strict"; return typeof this + k + this; }; return JSON.stringify({ a: 1n, b: [2n], c: Object(3n), d: 1 }); }),
  attempt(function () { return JSON.stringify(5n, function (k, v) { return k + v; }); }),
  attempt(function () { BigInt.prototype.toJSON = 4; return JSON.stringify([1n]); }),
  attempt(function () { delete BigInt.prototype.toJSON; Object.prototype.toJSON = function () { return "root"; }; return JSON.stringify([1n, 1, "s"]); }),
  attempt(function () { delete Object.prototype.toJSON; return JSON.stringify([1, "s"]) + attempt(function () { return JSON.stringify([1n]); }); })
];
out = out.map(String).join("|");`;

const PROPERTY_NAMES = `
var a = { 999999999999999999n: true, 1n() { return "bar"; }, get 0x10n() { return 7; } };
class C { 1n() { return "baz"; } static 2n = 5; 3n = 6; get [4n]() { return 8; } }
var { 1n: x, 0b10n: y } = { 1: "foo", 2: "two" };
function pattern({ 1n: p, ...rest }) { var q, { 2n: { 3n: r } } = { 2: { 3: "r" } }; ({ 0x4n: q = 4 } = rest); return [p, q, r, Object.keys(rest)]; }
var out = [pattern({ 1: "p", 5: 0 }).join(), Object.keys(a).join(), a["1"](), a[16], new C()[1](), C[2], new C()[3], new C()[4], x, y, a["1"].name, Object.getOwnPropertyNames(C.prototype).join()];
out = out.map(String).join("|");`;

const FOR_IN_HEADS = `
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var o = { p: 0 }, arr = [], order = [];
class P { #k; #j = 0; set all(x) { for (this.#k in x) order.push(this.#k); } get k() { return this.#k; } static bad(t, x) { for (t.#k in x); } }
var out = [
  attempt(function () { for (o.p in { a: 1, b: 2 }) order.push(o.p); return o.p; }),
  attempt(function () { var i = 0; for (arr[i++] in { x: 1, y: 2 }); return arr + "," + i; }),
  attempt(function () { var x; for ((x) in { ab: 1, c: 2 }); return x; }),
  attempt(function (p) { let u = 1; for (((u)) in { d: 1 }); for ((p) in { e: 1 }); return u + p; }),
  attempt(function () { var n, r = []; for ({ length: n } in { xyz: 1, z: 2 }) r.push(n); return r; }),
  attempt(function () { var p = new P(); p.all = { m: 1, n: 1 }; return p.k; }),
  attempt(function () { P.bad({}, { a: 1 }); }),
  attempt(function () { P.bad({}, {}); return "none"; }),
  attempt(function () { for (null.x in { a: 1 }); }),
  attempt(function () { var q = []; for (var z of [1, 2]) for (q[z] in { k: 1 }); return JSON.stringify(q); }),
  order.join()
];
out = out.map(String).join("|");`;

it.each([
  ["JSON.stringify reads the toJSON of a BigInt", TO_JSON],
  ["a BigInt literal names the property of its decimal value", PROPERTY_NAMES],
  ["a for-in head is any assignment target", FOR_IN_HEADS],
])("%s", (_label, program) => agreesWithNode(program, true, runnerOptions()), 60_000);

const NOT_EXTENSIBLE = `
function attempt(f) { try { f(); return "added"; } catch (e) { return e.name; } }
class Base { constructor(how) { if (how) Object[how](this); } }
class Field extends Base { #v; constructor(how) { super(how); this.#v = 42; } v() { return this.#v; } }
class Method extends Base { #m() { return 1; } m() { return this.#m(); } }
class Own { #a = 1; #b = (Object.preventExtensions(this), 2); }
class Returned { constructor(o) { return o; } }
class Marked extends Returned { #x = 1; static has(o) { return #x in o; } }
var proxy = new Proxy({}, {});
new Marked(proxy);
var out = [new Field().v(), new Method().m(), Marked.has(proxy),
  attempt(function () { new Field("preventExtensions"); }), attempt(function () { new Field("freeze"); }),
  attempt(function () { new Method("seal"); }), attempt(function () { new Own(); }),
  attempt(function () { class S { static #g = (Object.preventExtensions(S), 1); } }),
  attempt(function () { new Marked(Object.preventExtensions(function () {})); }),
  attempt(function () { class S { static #g = 1; static r() { Object.freeze(S); S.#g = 2; } } S.r(); })].join();`;

// This Node still adds them; test262 and the specification's current text do not.
it(
  "an object that is not extensible takes no private element",
  () => agreesWithNode(NOT_EXTENSIBLE, true, runnerOptions(), () => `42,1,true${",TypeError".repeat(6)},added`),
  60_000,
);
