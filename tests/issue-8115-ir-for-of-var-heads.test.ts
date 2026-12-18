// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8115 — on the Prepared path a `for (var … of v)` head, a name or a binding pattern, names the script's or the
// function's one hoisted binding, which each step assigns (§14.7.5.7 step 6.i.ii: BindingInitialization with an
// undefined environment is a PutValue): a closure made in the body sees the last value, code after the loop reads it,
// and a `var` that shares a parameter's name writes the parameter. Each compile takes seconds, so sub-checks are
// batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "script-level var heads: names and patterns, read after the loop, shared by closures, nested and labelled",
  async () =>
    agrees(`var r = [];
for (var x of [1, 2, 3]) r.push(x);
for (var [a, , b = 9, ...rest] of [[1, 2, undefined, 4, 5]]) r.push(a, b, rest.join("-"));
for (var { p, q: { z = "zd" } = {} } of [{ p: "P" }]) r.push(p, z);
r.push(x, a, b, p, z);
var fs = [];
for (var c of ["x", "y"]) fs.push(function () { return c; });
r.push(fs[0](), fs[1]());
var n = 0; for (var n of ["s", "t"]) {} r.push(n);
if (true) { for (var q of [4, 5]) { if (q === 4) continue; r.push("q" + q); } }
outer: for (var u of [1, 2]) { for (var w of [3, 4]) { if (w === 4) continue outer; r.push(u * w); } }
r.push(u, w);
try { for (var t of t) {} } catch (e) { r.push(e instanceof TypeError); }
var out = r.join("|");`),
  SLOW,
);

it(
  "a program iterator is closed where the body breaks, returns or throws, and the var keeps the last value",
  async () =>
    agrees(`var r = [], log = [];
function it(n) {
  var i = 0;
  var o = { next: function () { i++; return { done: i > n, value: i }; } };
  o["return"] = function () { log.push("ret"); return {}; };
  o[Symbol.iterator] = function () { return o; };
  return o;
}
for (var d of it(5)) { if (d === 2) break; }
r.push(d, log.join());
function g() { for (var e of it(5)) { if (e === 3) return e * 10; } }
r.push(g(), log.join());
try { for (var f of it(5)) { throw "boom"; } } catch (x) { r.push(x, f, log.join()); }
for (var [h] of [[1], [2]]) {}
r.push(h);
var out = r.join("|");`),
  SLOW,
);

it(
  "function var heads: hoisted, shared by closures, over a parameter, an outer name and an i32 loop counter",
  async () =>
    agrees(`var r = [];
function f1(list) { for (var x of list) {} return x; }
r.push(f1([1, 2, 3]), f1([]));
function f2(x) { for (var x of ["a", "b"]) {} return x; }
r.push(f2(5));
function f3(list) { var fs = []; for (var y of list) fs.push(function () { return y; }); return fs.map(function (h) { return h(); }).join(); }
r.push(f3([7, 8]));
function f4(list) { for (var [a, { b }] of list) {} return a + ":" + b; }
r.push(f4([[1, { b: 2 }], [3, { b: 4 }]]));
var x = "outer";
function f5() { for (var x of [1]) {} return x; }
r.push(f5(), x);
function f6(list) { var n = 0; for (var i of list) n += i; return n + "/" + i; }
r.push(f6([1, 2, 3]));
function f7() { var k = 0; for (var k of [10, 20]) {} k++; return k; }
r.push(f7());
function f8() { var s = 0; for (var i = 0; i < 3; i++) s += i; for (var i of [5]) s += i; return s + "," + i; }
r.push(f8());
var out = r.join("|");`),
  SLOW,
);

it(
  "a var head over a typed iterable, whose loop binds a slot of its own, is refused by name",
  async () => {
    expect(await refusal(`var n = 1; for (var s of n) {} var out = s;`, runnerOptions())).toContain(
      "for-of over f64 with a var head",
    );
  },
  SLOW,
);

// (#8129) A string iterates on the dynamic lane, by the realm's String iterator, so a var head writes its hoisted binding.
it(
  "a var head over a string writes the hoisted binding",
  async () => agrees(`for (var s of "ab") {} var out = s;`),
  SLOW,
);
