// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8100 — on the Prepared path Array.prototype.some, find and findIndex run the callback algorithms #8098 shares with
// %TypedArray.prototype%: some skips a hole (HasProperty before Get), find and findIndex visit it as `undefined`, and
// each reads any array-like `this` through `.call`. map creates its result by ArraySpeciesCreate; reduce, reduceRight and
// lastIndexOf read their optional argument by count (an explicit `undefined` is passed). Each compile takes
// seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "some, find and findIndex over Arrays with holes, array-likes and a thisArg",
  async () =>
    agrees(`var seen = "", o = { k: 3 };
var a = [1, , 3, 4];
var out = "" + a.some(function (v) { return v > 3; }) + a.some(function (v) { return v > 40; }) +
  a.some(function (v, i) { seen += i; return false; }) + seen + "|" +
  a.find(function (v) { return v > 2; }) + a.findIndex(function (v) { return v > 2; }) +
  a.find(function (v) { return v === undefined; }) + a.findIndex(function (v) { return v === undefined; }) +
  a.find(function () { return false; }) + a.findIndex(function () { return false; }) + "|" +
  [].some(function () { return true; }) + [1, 2].some(function (v) { return v === this.k; }, { k: 2 }) +
  [5, 6].find(function (v) { return v > this.k; }, o) + "|";
var like = { length: 3, 0: "a", 2: "c" };
var some = Array.prototype.some, find = Array.prototype.find, findIndex = Array.prototype.findIndex;
seen = "";
out += some.call(like, function (v, i, obj) { seen += i + v + (obj === like); return v === "c"; }) + seen +
  find.call(like, function (v) { return v === undefined; }) + findIndex.call(like, function (v) { return v === "c"; }) +
  some.call({ length: "2", 1: 0 }, function (v) { return v === 0; }) + find.call({}, function () { return true; });
seen = "";
var b = [1, 2, 3];
out += "|" + b.some(function (v, i) { seen += v; if (i === 0) { b.length = 2; b.push(9); } return false; }) + seen +
  b.find(function (v, i) { if (i === 0) b[2] = 7; return v === 7; }) +
  some.length + find.length + findIndex.length + some.name + find.name + findIndex.name;`),
  SLOW,
);

it(
  "a callback that is not callable is the TypeError, after the length is read",
  async () =>
    agrees(`function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor === TypeError ? "T" : "?"; } }
var read = 0; var like = { get length() { read++; return 2; } };
var out = t(function () { [1].some(); }) + t(function () { [1].find(3); }) + t(function () { [].findIndex({}); }) +
  t(function () { Array.prototype.some.call(like, null); }) + read +
  t(function () { Array.prototype.find.call(null, function () {}); }) +
  t(function () { Array.prototype.findIndex.call(undefined, function () {}); });`),
  SLOW,
);

it(
  "map creates its result by ArraySpeciesCreate and keeps a hole",
  async () =>
    agrees(`var a = [1, , 3];
var m = a.map(function (v, i, o) { return v * 10 + i + (o === a) + this.k; }, { k: 100 });
var like = { length: 2, 1: "b" };
var n = Array.prototype.map.call(like, function (v) { return v + v; });
var b = [1, 2]; b.constructor = undefined;
function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor === TypeError ? "T" : "?"; } }
var out = m.length + m.join() + m.hasOwnProperty(1) + "|" + Array.isArray(n) + n.length + Object.keys(n).join() +
  n[1] + "|" +
  b.map(function (v) { return v; }).join() + "|" +
  t(function () { [].map(); }) + Array.prototype.map.length + Array.prototype.map.name;`),
  SLOW,
);

it(
  "reduce and reduceRight: the initial value by argument count, the first present element, the TypeError",
  async () =>
    agrees(`function t(f) { try { return f(); } catch (e) { return e.constructor === TypeError ? "T" : "?"; } }
var log = "";
function add(acc, v, i, o) { log += i; return acc + v; }
var a = [1, , 3, 4];
var out = a.reduce(add) + a.reduce(add, "x") + a.reduceRight(add) + a.reduceRight(add, "y") + "|" + log + "|" +
  [].reduce(add, undefined) + [, , 5].reduce(add) + [5, , ,].reduceRight(add) + [].reduceRight(add, 0) + "|" +
  t(function () { return [].reduce(add); }) + t(function () { return [, ,].reduceRight(add); }) +
  t(function () { return [1].reduce(); }) + t(function () { return [1].reduceRight(null, 1); });
var like = { length: 3, 0: "a", 2: "c" };
var self = "";
out += "|" + Array.prototype.reduce.call(like, function (acc, v) { self += typeof this; return acc + v; }) + self +
  Array.prototype.reduceRight.call(like, function (acc, v) { return acc + v; }, "") +
  Array.prototype.reduce.call(like, function (acc, v) { return acc + v; }, undefined) +
  Array.prototype.reduce.apply([1, 2], [function (acc, v) { return acc * 10 + v; }]) +
  Array.prototype.reduce.length + Array.prototype.reduceRight.length + Array.prototype.reduceRight.name;
var g = [1, 2, 3];
out += "|" + g.reduce(function (acc, v, i) { if (i === 1) g.pop(); return acc + v; }) +
  [1, 2, 3].reduceRight(function (acc, v, i, o) { if (i === 2) o.length = 1; return acc + "," + v; });`),
  SLOW,
);

it(
  "lastIndexOf: down from length - 1, or from ToIntegerOrInfinity of a passed fromIndex",
  async () =>
    agrees(`var a = [1, 2, , 1, NaN, undefined];
var like = { length: 4, 0: "x", 2: "x" };
var lastIndexOf = Array.prototype.lastIndexOf;
var read = 0; var empty = { get length() { read++; return 0; } };
var out = a.lastIndexOf(1) + "," + a.lastIndexOf(1, 2) + "," + a.lastIndexOf(1, -3) + "," + a.lastIndexOf(1, -30) + "," +
  a.lastIndexOf(1, 30) + "," + a.lastIndexOf(1, -Infinity) + "," + a.lastIndexOf(1, NaN) + "," + a.lastIndexOf(1, undefined) +
  "," + a.lastIndexOf(1, "3.9") + "," + a.lastIndexOf(NaN) + "," + a.lastIndexOf(undefined) + "," + a.lastIndexOf() + "," +
  (1 / [0].lastIndexOf(0, -0)) + "|" + lastIndexOf.call(like, "x") + lastIndexOf.call(like, "x", 1) +
  lastIndexOf.call(like, undefined) + lastIndexOf.call(empty, 1, { valueOf: function () { read += 10; return 0; } }) + read +
  lastIndexOf.length + lastIndexOf.name;`),
  SLOW,
);
