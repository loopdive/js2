// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8331 — `getOrInsert` and `getOrInsertComputed` of Map and WeakMap (§24.1.3.7-8, §24.3.3.5-6) on the Prepared path:
// one algorithm for both collections. The expected answers are written out from the specification, since the node
// this suite runs on has no upsert to agree with. Each compile takes seconds, so the sub-checks share two programs.
import { afterEach, expect, it, vi } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

const PRELUDE = `function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }\n`;

/** `body`'s `out` is `expected`, and a program asserting another `out` throws. */
async function answers(body: string, expected: string): Promise<void> {
  const asserting = (answer: string) => `${PRELUDE}${body}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;
  expect(await runPrepared(asserting(expected), runnerOptions())).toBe("returned");
  expect(await runPrepared(asserting(`${expected}!`), runnerOptions())).toBe("threw");
}

it(
  "Map: present and absent keys, -0, the callback's argument and receiver, a callback that changes the map, receivers",
  async () =>
    answers(
      `var m = new Map([["a", 1]]); var o = {};
var out = "" + m.getOrInsert("a", 9) + m.getOrInsert("b", 2) + m.getOrInsert(o, 3) + m.get("b") + m.get(o) + m.size + m.getOrInsert("c") + m.has("c");
m.getOrInsert(-0, "z"); var zero = ""; m.forEach(function (v, k) { if (typeof k === "number") zero += 1 / k; });
out += "|" + m.getOrInsert(0, "y") + m.getOrInsert(NaN, "n") + m.getOrInsert(NaN, "m") + zero;
var calls = 0; var c = new Map([["a", 1]]);
out += "|" + c.getOrInsertComputed("a", function () { calls++; return 9; }) + calls
  + c.getOrInsertComputed("b", function (k) { "use strict"; calls++; return k + (this === undefined) + arguments.length; }) + calls + c.size
  + (1 / c.getOrInsertComputed(-0, function (k) { return 1 / k; })) + c.has(0);
var w = new Map([["x", 0]]);
out += "|" + w.getOrInsertComputed("k", function () { w.set("k", "inner"); w.set("y", 1); return "outer"; }) + w.get("k") + w.size;
var order = ""; w.forEach(function (v, k) { order += k; }); out += order;
out += "|" + w.getOrInsertComputed("d", function () { w.set("d", 1); w.delete("d"); w.delete("x"); return "re"; }) + w.get("d") + w.size + w.has("x");
var th = new Map();
out += "|" + t(function () { th.getOrInsertComputed("q", function () { th.set("q", "kept"); throw new RangeError("r"); }); }) + th.get("q") + th.size;
out += "|" + t(function () { m.getOrInsertComputed("a", 1); }) + t(function () { m.getOrInsertComputed("zz"); }) + m.has("zz")
  + t(function () { Map.prototype.getOrInsert.call(new WeakMap(), {}, 1); }) + t(function () { Map.prototype.getOrInsert.call(new Set(), 1, 1); })
  + t(function () { Map.prototype.getOrInsertComputed.call({}, 1, function () {}); }) + t(function () { Map.prototype.getOrInsert.call(1, 1, 1); });
out += "|" + Map.prototype.getOrInsert.length + Map.prototype.getOrInsertComputed.name;`,
      "123233undefinedtrue|znnInfinity|10btrue1120true|outerouter3xky|rere3false|RangeErrorkept1" +
        "|TypeErrorTypeErrorfalseTypeErrorTypeErrorTypeErrorTypeError|2getOrInsertComputed",
    ),
  SLOW,
);

it(
  "WeakMap: object and unregistered-symbol keys, CanBeHeldWeakly after IsCallable, a callback that sets its key",
  async () =>
    answers(
      `var k = {}, f = function () {}, s = Symbol("s"); var wm = new WeakMap([[k, 1]]);
var out = "" + wm.getOrInsert(k, 9) + wm.getOrInsert(f, 2) + wm.get(f) + wm.getOrInsert(s, 3) + wm.getOrInsert(s, 4) + wm.has(s)
  + wm.getOrInsert(Symbol.iterator, 5) + wm.get(Symbol.iterator) + (wm.set(Symbol("s"), 6) === wm) + wm.has(Symbol("s"));
var ws = new WeakSet(); ws.add(s); out += ws.has(s) + t(function () { ws.add(Symbol.for("r")); });
var calls = 0; var n = {};
out += "|" + wm.getOrInsertComputed(k, function () { calls++; }) + calls
  + wm.getOrInsertComputed(n, function (key) { "use strict"; calls++; return (key === n) + ":" + (this === undefined); }) + calls + wm.get(n);
var i = {}; out += "|" + wm.getOrInsertComputed(i, function () { wm.set(i, "inner"); return "outer"; }) + wm.get(i);
out += "|" + t(function () { wm.getOrInsert(1, 1); }) + t(function () { wm.getOrInsert("a", 1); }) + t(function () { wm.getOrInsert(Symbol.for("r"), 1); })
  + t(function () { wm.getOrInsertComputed(null, function () { calls += 10; }); }) + t(function () { wm.getOrInsertComputed(Symbol.for("r"), function () { calls += 10; }); }) + calls
  + t(function () { wm.getOrInsertComputed(k, 1); }) + t(function () { wm.getOrInsertComputed(1, 1); })
  + t(function () { WeakMap.prototype.getOrInsert.call(new Map(), {}, 1); }) + t(function () { WeakMap.prototype.getOrInsertComputed.call(new WeakSet(), {}, function () {}); })
  + t(function () { wm.set(Symbol.for("r"), 1); });`,
      "12233true55truefalsetrueTypeError|10true:true1true:true|outerouter" +
        "|TypeErrorTypeErrorTypeErrorTypeErrorTypeError1TypeErrorTypeErrorTypeErrorTypeErrorTypeError",
    ),
  SLOW,
);
