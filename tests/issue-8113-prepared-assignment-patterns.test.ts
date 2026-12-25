// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8113 — on the Prepared path a destructuring assignment (`[a, ...r] = v`, `({ a, b: o.p = 1 } = v)`) and a for-of
// head that is an assignment target (`for (x of v)`, `for (o.p of v)`, `for ([a, b] of v)`) run the binding-pattern
// walk over dynamic values: each target's reference before its value, the expression's value is its right side, and
// an iterator left open is closed where the pattern ends or a step, a default or a store throws. Each compile takes
// seconds, so sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "array and object assignment patterns over arrays and objects, nested, with defaults, rest and member targets",
  async () =>
    agrees(`var a, b, c, r, o = {}, log = [];
var vals = [1, 2, 3, 4];
var res = [a, , b = 9, ...r] = vals;
var s1 = (res === vals) + ":" + a + b + r.join();
({ a, b: o.p, c = 5 } = { a: 7, b: 8 });
var s2 = a + "," + o.p + "," + c;
[o["q"], [c, { d: o.d = "dd" }]] = [10, [11, {}]];
var s3 = o.q + "," + c + "," + o.d;
var k = "key";
({ [k]: a, 0: b } = { key: "K", 0: "zero" });
var s4 = a + b;
[a = log.push("default"), b = log.push("unused")] = [undefined, 2];
var s5 = a + "," + b + "," + log.join();
function f(v) { var x, y; [x, ...y] = v; return x + "/" + y.length; }
var s6 = f(["a", "b", "c"]) + f([]);
var t = []; [t[0], t[1]] = [t[1], "first"];
var s7 = t.join();
function swap(p, q) { [p, q] = [q, p]; return "" + p + q; }
var out = [s1, s2, s3, s4, s5, s6, s7, swap(1, 2)].join("|");`),
  SLOW,
);

it(
  "for-of heads that are assignment targets: a name, a member and array and object patterns",
  async () =>
    agrees(`var a, b, o = {}, n = 0, seen = [];
for ([a, b] of [[1, 2], [3, 4]]) n += a * b;
for (o.z of [5, 6]) n += o.z;
for ({ a, b = 1 } of [{ a: 100 }, { a: 200, b: 2 }]) n += a * b;
for (a of [7]) {}
function g(list) { var x, keys = []; for (x of list) keys.push(x); for ([x] of [list]) keys.push(x); return keys.join() + "/" + x; }
var out = n + "|" + a + "|" + g(["p", "q"]);`),
  SLOW,
);

it(
  "the order of references, steps and stores, and errors: a nullish source, a throwing setter, an unresolvable key",
  async () =>
    agrees(`var S = Symbol, log = [];
var src = { get a() { log.push("get a"); return 1; }, get b() { log.push("get b"); return 2; } };
var tgt = { set x(v) { log.push("set x " + v); }, set y(v) { log.push("set y " + v); } };
function ref(name) { log.push("ref " + name); return tgt; }
({ a: ref("x").x, b: ref("y").y } = src);
[ref("x").x, ref("y").y] = [3, 4];
function t(f) { try { f(); return "ok"; } catch (e) { return typeof e === "string" ? e : e instanceof TypeError ? "T" : "?"; } }
var r = [];
r.push(t(function () { var a; ({ a } = null); }));
r.push(t(function () { var a; [a] = undefined; }));
r.push(t(function () { var a; ({ a } = undefined); }));
r.push(t(function () { var o = { set p(v) { throw "setter"; } }; [o.p] = [1]; }));
r.push(t(function () { var u; [u.p] = [1]; }));
var out = log.join() + "|" + r.join(" ");`),
  SLOW,
);

it(
  "a computed key of a target is converted where its value is stored, behind the read, the step and the default",
  async () =>
    agrees(`var log = [];
var tgt = { set q(v) { log.push("set " + v); } };
var key = { toString: function () { log.push("key"); return "q"; } };
var src = { get p() { log.push("get"); return undefined; } };
function other() { log.push("default"); return 1; }
({ p: tgt[key] = other() } = src);
var it = { next: function () { log.push("step"); return { get done() { log.push("done"); return true; } }; } };
var list = {}; list[Symbol.iterator] = function () { return it; };
[tgt[key]] = list;
tgt[key] = (log.push("right"), 2);
var out = log.join();`),
  SLOW,
);

it(
  "a program iterator assigned from is closed at the pattern's end and where a store or a default throws, not where its step throws",
  async () =>
    agrees(`var log = [];
function iter(n, nextThrows, yieldsUndefined) {
  var it = { i: 0, next: function () { log.push("next"); if (nextThrows) throw "next threw"; this.i++; return { done: this.i > n, value: yieldsUndefined ? undefined : this.i }; } };
  it["return"] = function () { log.push("return"); return {}; };
  var o = {}; o[Symbol.iterator] = function () { return it; };
  return o;
}
function t(f) { try { f(); return "ok"; } catch (e) { return String(e); } }
var a, b, r;
var r1 = t(function () { [a] = iter(3); });
var r2 = t(function () { [a, b] = iter(1); });
var r3 = t(function () { [a, ...r] = iter(3); });
var r4 = t(function () { var o = { set p(v) { throw "setter"; } }; [o.p] = iter(3); });
var r5 = t(function () { [a] = iter(3, true); });
var r6 = t(function () { [a = (function () { throw "default"; })()] = iter(1, false, true); });
var n = 0;
for ([a, b] of [iter(2)]) n++;
for (a of iter(5)) { if (a === 2) break; }
var out = [r1, r2, r3, r4, r5, r6, a, b, r.join(), n].join() + "|" + log.join();`),
  SLOW,
);

it(
  "a pattern or for-of head writing a loop counter or a number-initialised local stores the value it reads",
  async () =>
    agrees(`function counter() { var r = ""; for (let i = 0; i < 3; i++) { [i] = [i + 1]; r += i; } return r; }
function counterHead() { var r = ""; for (let i = 0; i < 3; i++) { for (i of [3]) {} r += i; } return r; }
function numeric(v) { var a = 1, b = 2, x = 0; [a] = ["x"]; ({ b } = v); for (x of [4, 5]) {} return a + b + x; }
var out = [counter(), counterHead(), numeric({ b: true })].join();`),
  SLOW,
);
