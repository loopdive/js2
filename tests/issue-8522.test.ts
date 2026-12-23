// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8522) Array.prototype.flat and flatMap.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);
const NESTED = `var a = [1, [2, [3, [4, [5]]]], [[]], 6];`;

it.each([
  [
    "depths",
    `${NESTED} var out = [a.flat().length, a.flat(2).length, a.flat(3).join("|"), a.flat(Infinity).join("|")].join("/");`,
  ],
  [
    "depths that are converted",
    `${NESTED} var out = [0, -1, NaN, "1", null, undefined, true, {}, 1.9].map(function (d) { return a.flat(d).length; }).join();`,
  ],
  ["holes", `var r = [1, , [2, , 3], , []].flat(); var out = r.length + "," + (1 in r) + r.join();`],
  [
    "array-likes, which it flattens as receiver only",
    `var r = Array.prototype.flat.call({ length: 3, 0: [1, 2], 2: { length: 1, 0: 5 } });
var out = r.length + typeof r[2] + Array.isArray(r);`,
  ],
  ["an array in itself", `var c = []; c.push(1, c); var out = "" + c.flat(5).length;`],
  [
    "an array that shrinks while it is read",
    `var a = [1, [2, 3], 4]; Object.defineProperty(a[1], "0", { get: function () { a.length = 1; return "g"; } });
var out = a.flat().join();`,
  ],
  [
    "no setter of the prototype",
    `Object.defineProperty(Array.prototype, "0", { set: function () { throw 1; }, configurable: true });
var out = [[1, [2]]].flat(3).join();`,
  ],
  [
    "a deep nesting",
    `var d = []; for (var i = 0; i < 2000; i++) { var e = []; e.push(d, i); d = e; }
var r = d.flat(Infinity); var out = r.length + "," + r[0] + "," + r[1999];`,
  ],
])("flat: %s", (_name, source) => agrees(source), 600000);

it.each([
  [
    "one level of the mapped arrays",
    `var r = [1, 2, 3].flatMap(function (x) { var m = []; m.push(x, [x]); return x === 2 ? x : m; });
var out = r.length + "," + Array.isArray(r[1]) + r[2];`,
  ],
  [
    "empty and holed answers",
    `var out = "" + [1, 2, 3].flatMap(function (x) { var m = []; if (x === 2) m[1] = 7; return m; }).length;`,
  ],
  [
    "the callback's arguments and receiver",
    `var log = [], t = {}; [7, , 8].flatMap(function (v, i, a) { log.push(v, i, a.length, this === t); }, t);
var out = log.join();`,
  ],
  [
    "a callback that throws",
    `var n = 0, out; try { [1, 2, 3].flatMap(function (x) { n++; if (x > 1) throw new RangeError("r"); return x; }); }
catch (e) { out = e.name + n; }`,
  ],
])("flatMap: %s", (_name, source) => agrees(source), 600000);

it("throws the TypeErrors, the callback's before the constructor is read", async () => {
  await agrees(`
    var log = [], a = [1];
    Object.defineProperty(a, "constructor", { get: function () { log.push("constructor"); return undefined; } });
    function attempt(f) { try { f(); } catch (e) { log.push(e.name); } }
    attempt(function () { a.flatMap(); });
    attempt(function () { a.flatMap({}); });
    attempt(function () { a.flat(Symbol()); });
    attempt(function () { Array.prototype.flat.call(null); });
    attempt(function () { a.flat(); });
    var out = log.join();`);
}, 600000);

it("flat and flatMap fill what a species constructor makes", async () => {
  await agrees(`
    function S(length) { this.made = length; }
    function shown(r) { return [r instanceof S, Array.isArray(r), r.made, r.length, r[0], r[1]].join("|"); }
    var a = [[1], 2]; a.constructor = { [Symbol.species]: S };
    var out = shown(a.flat()) + " " + shown(a.flatMap(function (x) { return x; }));`);
}, 600000);

it("aborts by name for a species constructor that answers a Proxy", async () => {
  await abortsAtRunTime(
    `var a = [[1]]; a.constructor = { [Symbol.species]: function () { return new Proxy([], {}); } }; var out = "" + a.flat();`,
    runnerOptions(),
    "ArraySpeciesCreate constructing a Proxy",
  );
}, 600000);
