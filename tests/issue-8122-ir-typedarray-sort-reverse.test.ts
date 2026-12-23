// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8122 — on the Prepared path Array.prototype.includes and %TypedArray.prototype%'s includes, reverse and sort run one
// algorithm each over Array.prototype's or a TypedArray's elements. Each compile takes seconds, so the sub-checks are
// batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "includes compares by SameValueZero, reads holes and converts fromIndex",
  async () =>
    agrees(`var a = new Float64Array([1, NaN, -0, 4]); var log = "";
function t(f) { try { return f(); } catch (e) { return e.constructor.name; } }
var from = { valueOf: function () { log += "v"; return 1; } };
var out = "" + a.includes(NaN) + a.includes(0) + a.includes(-0) + a.includes(4, -1) + a.includes(1, 1) + a.includes(1, from) +
  a.includes("1") + a.includes() + new Int8Array(0).includes(0, { valueOf: function () { log += "x"; return 0; } }) +
  new Int8Array([7]).includes(7, Infinity) + new Int8Array([7]).includes(7, -Infinity) + "|" +
  [1, , 3].includes(undefined) + [1, , 3].indexOf(undefined) + [NaN].includes(NaN) + [NaN].indexOf(NaN) + ["a"].includes("a") +
  [-0].includes(0) + [from].includes(from) + [{}].includes({}) + [true].includes(1) +
  Array.prototype.includes.call({ length: 2, 0: "x", 1: NaN }, NaN) + [].includes(undefined) + "|" + log +
  t(function () { return Int8Array.prototype.includes.call([1], 1); }) + Int8Array.prototype.includes.length +
  Array.prototype.includes.length;`),
  SLOW,
);

it(
  "reverse swaps a TypedArray's elements in place",
  async () =>
    agrees(`function t(f) { try { return f(); } catch (e) { return e.constructor.name; } }
var a = new Int8Array([1, 2, 3, 4, 5]); var r = a.reverse(); var e = new Float32Array(0).reverse();
var out = (r === a) + a.join() + "|" + new Uint8Array([1, 2]).reverse().join() + e.length + "|" + [1, , 3].reverse().length +
  t(function () { return Int8Array.prototype.reverse.call([1, 2]); }) + Int8Array.prototype.reverse.length;`),
  SLOW,
);

it(
  "sort orders a TypedArray numerically: -0 before +0, NaN last, stable under a comparefn",
  async () =>
    agrees(`function t(f) { try { return f(); } catch (e) { return e.constructor.name; } }
var f = new Float64Array([3, NaN, -0, 0, -Infinity, 1e3, -1, NaN, 0, -0]); var s = f.sort();
var signs = ""; for (var i = 0; i < 4; i++) signs += 1 / s[i + 1] > 0 ? "+" : "-";
var calls = 0; var g = new Int16Array([5, 1, 4, 2, 3, 8, 7, 6]);
g.sort(function (x, y) { calls++; return (x >> 2) - (y >> 2); });
var d = new Uint8Array([20, 100, 3]); var big = new Int32Array(100); for (var k = 0; k < 100; k++) big[k] = (k * 37) % 101;
big.sort(); var ok = true; for (var k = 1; k < 100; k++) if (big[k - 1] > big[k]) ok = false;
var out = (s === f) + s.join() + signs + "|" + g.join() + (calls > 0) + "|" + d.sort().join() +
  d.sort(undefined).join() + d.sort(function (x, y) { return y - x; }).join() + ok + "|" +
  new Int8Array([2, 1]).sort(function () { return NaN; }).join() + "|" +
  t(function () { return d.sort(null); }) + t(function () { return d.sort({}); }) +
  t(function () { return d.sort(function () { throw new RangeError(); }); }) +
  t(function () { return Int8Array.prototype.sort.call([2, 1]); }) + Int8Array.prototype.sort.length;`),
  SLOW,
);

it(
  "Array.prototype.sort: ToString order, undefined last, holes deleted, comparefn stable",
  async () =>
    agrees(`function t(f) { try { return f(); } catch (e) { return e.constructor.name; } }
var a = [10, 9, 1, undefined, , "b", "a", 100]; var r = a.sort();
var people = [["a", 2], ["b", 1], ["c", 2], ["d", 1], ["e", 0]];
people.sort(function (x, y) { return x[1] - y[1]; });
var names = ""; for (var i = 0; i < people.length; i++) names += people[i][0];
var o = { length: 4, 0: "z", 2: "y", 3: undefined }; Array.prototype.sort.call(o);
var out = (r === a) + a.length + a.join() + (3 in a) + (7 in a) + "|" + names + "|" + o[0] + o[1] + o[2] + ("3" in o) +
  [3, 1, 2].sort(function (x, y) { return y - x; }).join() + [].sort().length + "|" +
  t(function () { return [1].sort(1); }) + t(function () { return [2, 1].sort(function () { throw new TypeError(); }); }) +
  Array.prototype.sort.length;`),
  SLOW,
);
