// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8097 — on the Prepared path the built-ins that iterate (Array.from, the Map and Set constructors, a TypedArray
// constructor, the Promise combinators) run a program's iterator by the protocol: @@iterator is called and must answer an object, `next` is
// read once, each answer must be an object whose `done` ends the loop, and a throw of the consumer's step closes the
// iterator (its `return` called, the original error winning). A generator object is its own iterator
// (%IteratorPrototype%[@@iterator]). Each compile takes seconds, so sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

const COUNTING = `var log = [];
function counting(n) {
  var it = { i: 0 };
  Object.defineProperty(it, "next", { get: function () { log.push("get next"); return function () {
    log.push("next"); this.i++; return { done: this.i > n, value: this.i }; }; } });
  it["return"] = function () { log.push("return"); return {}; };
  var o = {}; o[Symbol.iterator] = function () { log.push("@@iterator"); return it; };
  return o;
}`;

it(
  "Array.from, Map, Set and a TypedArray over a program iterator",
  async () =>
    agrees(`${COUNTING}
var a = Array.from(counting(3), function (v, i) { return v * 10 + i; });
var m = new Map(Array.from(counting(2), function (v) { return [v, "v" + v]; }));
var s = new Set(counting(3));
var t = new Int8Array(counting(2));
function C() { log.push("construct"); }
var c = Array.from.call(C, counting(1));
var out = a.join() + "|" + m.get(2) + m.size + "|" + s.size + s.has(3) + "|" + t.join() + "|" + c.length + c[0] +
  "|" + log.join();`),
  SLOW,
);

it(
  "a throwing step closes the iterator and its error wins; the protocol's own errors do not close",
  async () =>
    agrees(`${COUNTING}
function t(f) { try { f(); return "ok"; } catch (e) { return e === 7 ? "7" : e.constructor === TypeError ? "T" : "?"; } }
var r1 = t(function () { Array.from(counting(3), function () { throw 7; }); });
var bad = {}; bad[Symbol.iterator] = function () { return 1; };
var nonObject = {}; nonObject[Symbol.iterator] = function () { return { next: function () { return 2; } }; };
var r3 = t(function () { Array.from(bad); }) + t(function () { Array.from(nonObject); });
var r4 = t(function () { new Map(counting(1)); });
var throwing = counting(2); var opened = throwing[Symbol.iterator]();
throwing[Symbol.iterator] = function () { opened["return"] = function () { log.push("throwing return"); throw 9; }; return opened; };
var r5 = t(function () { Array.from(throwing, function () { throw 7; }); });
var truthy = {}; truthy[Symbol.iterator] = function () { return { next: function () { return { done: "yes", value: 1 }; } }; };
var out = r1 + r3 + r4 + r5 + Array.from(truthy).length + "|" + log.join();`),
  SLOW,
);

it(
  "a generator object is its own iterator",
  async () =>
    agrees(`function* g(a) { yield a; yield a + 2; }
var gen = g(1);
var a = Array.from(gen);
var s = new Set(g(4));
var t = new Uint8Array(g(5));
var out = a.join() + "|" + s.size + s.has(6) + "|" + t.join() + "|" + Array.from(gen).length;`),
  SLOW,
);

it(
  "the Promise combinators over a program iterator: a throwing step closes it before the rejection, `next`'s does not",
  async () =>
    printsAsNode(`${COUNTING}
Promise.all(counting(3)).then(function (v) { print("all " + v.join("|")); });
Promise.allSettled(counting(1)).then(function (v) { print("settled " + v[0].status + " " + v[0].value); });
Promise.race(counting(2)).then(function (v) { print("race " + v); });
function C(executor) { executor(function () {}, function (e) { print("C rejected " + e + " " + log.join()); }); }
C.resolve = function () { throw "resolve threw"; };
log = [];
Promise.all.call(C, counting(2));
var broken = {}; broken[Symbol.iterator] = function () { return { next: function () { throw "next threw"; },
  "return": function () { print("never closed"); } }; };
Promise.race(broken).then(null, function (e) { print("race rejected " + e); });
print("sync " + log.length);`),
  SLOW,
);
