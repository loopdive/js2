// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** Before each program: `show` spells an Array with its own indices, `failure` names what a call throws. */
const PRELUDE = `
  var out = [];
  function show(a) {
    out.push((Array.isArray(a) ? "[" : "no array [") + a.join() + "]" + a.length + ":" + Object.getOwnPropertyNames(a).join("+"));
  }
  function failure(f) { try { f(); out.push("no error"); } catch (e) { out.push(e.name || String(e)); } }
`;
const agrees = (source: string) =>
  agreesWithNode(`${PRELUDE}${source}\nout = out.join(" ");`, true, runnerOptions(), freshRealmOut);

it("each method answers a new Array and leaves the receiver as it is", async () => {
  await agrees(`
    var a = [3, 1, 2];
    show(a.toReversed()); show(a.toSorted()); show(a.toSpliced(1, 1, 8, 9)); show(a.with(1, 7)); show(a);
    out.push(a.toReversed() === a, a.toSorted() === a, a.toSpliced() === a, a.with(0, 3) === a);
    show([].toReversed()); show([].toSorted()); show([].toSpliced(0, 1)); show([5].toReversed()); show([5].toSorted());
    var frozen = Object.freeze([2, 1]);
    show(frozen.toReversed()); show(frozen.toSorted()); show(frozen.toSpliced(0, 0, 0)); show(frozen.with(0, 9));
    for (var method of ["toReversed", "toSorted", "toSpliced", "with"]) out.push([][method].name + [][method].length);
  `);
}, 600_000);

it("toSpliced takes every shape of start, count and items", async () => {
  await agrees(`
    var a = [1, 2, 3, 4, 5];
    show(a.toSpliced()); show(a.toSpliced(undefined)); show(a.toSpliced(2)); show(a.toSpliced(2, undefined));
    show(a.toSpliced(-2)); show(a.toSpliced(-9, 1)); show(a.toSpliced(9, 1, 6)); show(a.toSpliced(1, -3, 6));
    show(a.toSpliced("1", "2.9")); show(a.toSpliced(NaN, Infinity)); show(a.toSpliced(1, 1, 8));
    show(a.toSpliced(1, 0, 7, 8, 9)); show(a.toSpliced(4, 1, undefined));
    var toSpliced = a.toSpliced;
    show(toSpliced.apply(a, [1, 1, "x", "y"])); show(toSpliced.apply(a, [])); show(toSpliced.call(a, 3));
  `);
}, 600_000);

it("with replaces the element at a relative index, or throws a RangeError", async () => {
  await agrees(`
    var a = [1, 2, 3];
    show(a.with(0, "x")); show(a.with(-1, "x")); show(a.with(-3, "x")); show(a.with("1", "x")); show(a.with(1.9, "x"));
    show(a.with(-0.5, "x")); show(a.with(NaN, "x")); show(a.with(undefined, "x")); show(a.with(1)); show(a.with());
    for (var index of [3, -4, Infinity, -Infinity]) failure(function () { a.with(index, 0); });
    failure(function () { [].with(0, 0); });
  `);
}, 600_000);

it("toSorted sorts as sort does, with a comparefn or by code units, and keeps equal elements in order", async () => {
  await agrees(`
    show([10, 9, 1, undefined, 2, "b", "a", null].toSorted());
    show([10, 9, 1, undefined, 2].toSorted(function (x, y) { return x - y; }));
    show([1, 2, 3].toSorted(undefined)); show([1, 2, 3].toSorted(function () { return NaN; }));
    var rows = [], i;
    for (i = 0; i < 40; i++) rows.push({ key: (i * 7) % 5, at: i });
    out.push(rows.toSorted(function (x, y) { return x.key - y.key; }).map(function (r) { return r.key + "." + r.at; }).join());
    for (var bad of [null, true, "", 42, {}]) failure(function () { [1].toSorted(bad); });
    failure(function () { Array.prototype.toSorted.call({ get length() { throw "length read"; } }, 5); });
    failure(function () { [2, 1].toSorted(function () { throw "compared"; }); });
  `);
}, 600_000);

it("a hole becomes the value its Get answers", async () => {
  await agrees(`
    var holes = [0, , 2, , 4];
    Array.prototype[3] = "inherited";
    show(holes.toReversed()); show(holes.toSorted()); show(holes.toSpliced(0, 1, "i")); show(holes.with(0, 9));
    show(holes.toSpliced(4, 0)); show([, , ].toSorted());
  `);
}, 600_000);

it("an array-like is read in the specified order and answers an Array", async () => {
  await agrees(`
    var log = [];
    function logged() {
      return {
        get length() { log.push("length"); return 3; },
        get 0() { log.push(0); return "b"; }, get 1() { log.push(1); return "a"; }, get 2() { log.push(2); return "c"; },
        get constructor() { log.push("constructor"); return Object; },
      };
    }
    function number(name, n) { return { valueOf: function () { log.push(name); return n; } }; }
    var p = Array.prototype;
    show(p.toReversed.call(logged()));
    show(p.toSorted.call(logged(), function (x, y) { return x < y ? 1 : -1; }));
    show(p.toSpliced.call(logged(), number("start", 1), number("count", 1), "x", "y"));
    show(p.with.call(logged(), number("index", 1), "x"));
    failure(function () { p.with.call(logged(), -9, "x"); });
    out.push(log.join());
  `);
}, 600_000);

it("a Number, null and lengths past the limits", async () => {
  await agrees(`
    var p = Array.prototype;
    show(p.toReversed.call(5)); show(p.toSorted.call(false)); show(p.toSpliced.call({ length: -2 }, 0, 0, 2, 3));
    for (var method of ["toReversed", "toSorted", "toSpliced", "with"]) {
      failure(function () { p[method].call(null, 0, 0); });
      failure(function () { p[method].call(undefined, 0, 0); });
      failure(function () { p[method].call({ length: 4294967296, get 0() { throw "read"; } }, undefined, 0); });
    }
    failure(function () { p.toSpliced.call({ length: 4294967295 }, 0, 0, 1); });
    failure(function () { p.toSpliced.call({ length: Infinity }, 0, 0, 1); });
    show(p.toSpliced.call({ 9007199254740989: "y", 9007199254740990: "z", length: Infinity }, 0, 9007199254740989));
  `);
}, 600_000);
