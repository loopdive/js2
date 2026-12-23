// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8109 — on the Prepared path a for-of statement and an array binding pattern over a program's iterator or a
// generator object run the iterator protocol: @@iterator called once, `next` read once and called per step, and the
// iterator closed (its `return` called) on `break`, `return`, `continue` of an outer loop, a throw (whose error wins
// over the close's) and at the end of a pattern that left it open (whose close's errors and non-Object answer throw).
// A step that throws does not close. Each compile takes seconds, so sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

const COUNTING = `var log = [];
function counting(n) {
  var it = { i: 0, next: function () { log.push("next"); this.i++; return { done: this.i > n, value: this.i }; } };
  it["return"] = function () { log.push("return"); return {}; };
  var o = {}; o[Symbol.iterator] = function () { log.push("@@iterator"); return it; };
  return o;
}
function* g() { yield 1; yield 2; yield 3; }`;

it(
  "for-of and array patterns over a program iterator and a generator, closed on every early exit",
  async () =>
    agrees(`${COUNTING}
var s = 0;
for (let x of g()) { s += x; }
for (const x of counting(3)) { s += x * 10; if (x === 2) break; }
function f() { for (var k = 0; k < 1; k++) { for (let x of counting(5)) { if (x === 3) return x; } } }
s += f() * 100;
try { for (let x of counting(5)) { throw 7; } } catch (e) { log.push("caught " + e); }
outer: for (let a of [1, 2]) { for (let x of counting(5)) { continue outer; } }
var [p, , q] = g();
var [r] = counting(4);
var [u, ...rest] = counting(3);
var [aa, bb] = [5, 6];
for (const v of [7, 8]) s += v;
var gen = g();
for (let x of gen) break;
var after = gen.next();
var out = s + "|" + p + q + r + u + rest.join() + aa + bb + after.done + after.value + "|" + log.join();`),
  SLOW,
);

it(
  "the close's completion: a normal one throws what the close throws or a non-Object answer, a throw keeps its error",
  async () =>
    agrees(`var log = [];
function iter(ret) {
  var it = { i: 0, next: function () { this.i++; if (this.i > 9) throw "next threw"; return { done: false, value: this.i }; } };
  if (ret) it["return"] = ret;
  var o = {}; o[Symbol.iterator] = function () { return it; };
  return o;
}
function t(f) { try { return "ok:" + f(); } catch (e) { return e.constructor === TypeError ? "T" : String(e); } }
var r = [];
r.push(t(function () { for (let x of iter(function () { throw "return threw"; })) break; }));
r.push(t(function () { for (let x of iter(function () { return 1; })) break; }));
r.push(t(function () { for (let x of iter(function () { throw "return threw"; })) throw "body"; }));
r.push(t(function () { for (let x of iter(function () { log.push("return"); return {}; })) {} }));
r.push(t(function () { var [a, b] = iter(function () { return 3; }); return a + b; }));
r.push(t(function () { var [a, { b: { c } }] = iter(function () { log.push("pattern return"); }); }));
function answering(value) { var o = {}; o[Symbol.iterator] = function () { return { next: function () { return value; } }; }; return o; }
r.push(t(function () { var [a] = answering(2); }));
var out = r.join(" ") + "|" + log.join();`),
  SLOW,
);

// A leaf's value is read before the next step overwrites the iteration's record, also where its only use is past the
// pattern (a `return`): over arrays in each kind of program that iterates by the protocol, and over a program iterator.
const LEAVES = `function first(o) { let [a, b] = o; return a; }
function pair(o) { var [a, b] = o; return [a, b]; }
function three(o) { const [a, b, c] = o; return [a, b, c].join(); }
function param([a, b]) { return a; }
var leaves = first([1, 2]) + "," + pair([3, 4, 5]).join() + "," + three([6, 7, 8]) + "," + param([9, 10]);`;

it(
  "array-pattern leaves used only past the pattern keep each step's value",
  async () => {
    await agrees(`var S = Symbol;
${LEAVES}
function counting(n) {
  var o = {};
  o[Symbol.iterator] = function () { return { i: 0, next: function () { this.i++; return { done: this.i > n, value: this.i }; } }; };
  return o;
}
var out = leaves + "|" + first(counting(3)) + pair(counting(3)).join() + three(counting(3)) + param(counting(3));`);
    await agrees(`function* g() { yield 1; yield 2; yield 3; }
${LEAVES}
var out = leaves + "|" + first(g()) + pair(g()).join() + three(g()) + param(g());`);
    await agrees(`var u = new Uint8Array([1, 2, 3]);
${LEAVES}
var out = leaves + "|" + three(u);`);
  },
  SLOW,
);
