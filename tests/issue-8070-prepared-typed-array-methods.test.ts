// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8070 — on the Prepared path %TypedArray.prototype%'s methods are function values of the realm whose call validates
// its receiver (ValidateTypedArray's TypeError); indexOf, join, forEach, every and fill run (Array.prototype's own
// algorithms over a TypedArray's [[ArrayLength]], fill its own); another method on a TypedArray is the run-time abort
// by name. Array.prototype.slice runs over any array-like. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "the methods are function values whose call validates the receiver",
  async () =>
    agrees(`var TypedArray = Object.getPrototypeOf(Int8Array); var P = TypedArray.prototype;
function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor === TypeError ? "T" : "?"; } }
var names = ["copyWithin", "every", "fill", "filter", "find", "indexOf", "join", "map", "reduce", "set", "slice", "sort", "subarray", "values"];
var out = "";
for (var i = 0; i < names.length; i++) {
  var m = P[names[i]];
  out += typeof m + m.name + m.length + P.hasOwnProperty(names[i]) + (m === Int8Array.prototype[names[i]]) +
    t(function () { m(); }) + t(function () { m.call({}); }) + t(function () { m.call([]); }) +
    t(function () { m.call(new ArrayBuffer(4)); }) + t(function () { m.call(new DataView(new ArrayBuffer(4))); }) +
    t(function () { m.call(1); }) + ",";
}`),
  SLOW,
);

it(
  "indexOf, join, forEach, every and fill over a TypedArray's elements",
  async () =>
    agrees(`var a = new Int16Array([1, 2, 3, 2, -1]); var f = new Float64Array([NaN, 0, -0, 1.5]);
var log = "";
a.forEach(function (v, i, o) { log += v + ":" + i + (o === a) + (this === f); }, f);
Object.defineProperty(a, "length", { value: 1 });
var out = a.indexOf(2) + "," + a.indexOf(2, 2) + "," + a.indexOf(2, -2) + "," + a.indexOf(2, 9) + "," + a.indexOf(9) +
  "," + a.indexOf("2") + "," + f.indexOf(NaN) + "," + f.indexOf(-0) + "|" + a.join() + a.join("") + f.join(undefined) +
  new Int8Array(0).join("x") + "|" + log + "|" + a.every(function (v) { return v < 4; }) +
  a.every(function (v, i) { return i < 2; }) + "|" + new Uint8Array(5).fill(300, 1, -1).join() +
  new Float32Array(3).fill("1.5").join() + new Int8Array(4).fill({ valueOf: function () { log += "v"; return 7; } }, -2).join() +
  new Uint8ClampedArray(3).fill(-5, NaN, Infinity).join() + new Int32Array(2).fill().join() + log.slice(-1) +
  (a.fill(0, 4) === a);`),
  SLOW,
);

it(
  "Array.prototype.slice over Arrays and array-likes",
  async () =>
    agrees(`var holes = [1, , 3, 4].slice(1);
var like = Array.prototype.slice.call({ length: 4, 0: "a", 2: "c", 3: "d" }, -3, -1);
var out = [1, 2, 3, 4].slice(1, -1).join() + "|" + [1, 2, 3].slice().join() + "|" + holes.length + (0 in holes) + holes.join() +
  "|" + like.length + Array.isArray(like) + like.join("/") + "|" + [1, 2, 3].slice(2, 1).length + [1, 2, 3].slice(NaN, undefined).join() +
  [1, 2, 3].slice(-9, 9).join() + [1, 2, 3].slice({ valueOf: function () { return 1; } }, "2").join() + "|" +
  Array.prototype.slice.call(new Int8Array([5, 6, 7]), 1).join();`),
  SLOW,
);

it(
  "at counts from either end",
  async () => agrees(`var a = new Float32Array(2); a[1] = 5; var out = String(a.at(0)) + a.at(-1) + a.at(2);`),
  SLOW,
);

it(
  "a method the realm does not model is refused by name after the validation",
  async () => {
    await abortsAtRunTime(
      `new Float32Array(2).toReversed();`,
      runnerOptions(),
      "%TypedArray%.prototype.toReversed on a TypedArray",
    );
  },
  SLOW,
);

it(
  "a method's name is an ordinary key without a TypedArray: %TypedArray.prototype% is in no chain",
  async () =>
    agrees(`var e = {}; var o = { set: 1 };
var out = "" + ("set" in e) + ("subarray" in e) + ("set" in o) + (delete o.set) + ("set" in o);`),
  SLOW,
);

it(
  "TypedArray shares Array's toString and dispatches the current join once",
  async () =>
    agrees(`var a = new Uint8Array([3, 5]);
var p = Object.getPrototypeOf(Uint8Array.prototype);
var out = "" + (p.toString === Array.prototype.toString) + "|" + a.toString();
Object.defineProperty(a, "length", {value: 1});
out += "|" + a.toString();
var calls = 0;
Object.defineProperty(a, "join", {get: function () { calls++; return function () { return this === a ? "self" : "other"; }; }});
out += "|" + a.toString() + "|" + calls;
try { p.toString.call({join: p.join}); out += "bad"; } catch (e) { out += e instanceof TypeError; }`),
  SLOW,
);
