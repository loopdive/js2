// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9074, #9660, #9680) Gives loops arrays of every kind and checks them against node.
import { expect } from "vitest";
import { compileAfterRpc } from "./prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./prepared-node-agreement.js";
import { watFunction } from "./wat-functions.js";

/** `each(loop)` calls `loop(array, k)` for every array. `asked` counts how often a value is converted. */
const PRELUDE = `"use strict";
var out = "";
function put(v) { out += (v === 0 && 1 / v < 0 ? "-0" : typeof v + String(v)) + ";"; }
var asked = 0;
var counted = { valueOf: function () { asked++; return 3; } };
var throwing = { valueOf: function () { asked++; throw new RangeError("asked"); } };
function getter(at) {
  var a = [1, 2, 3, 4];
  Object.defineProperty(a, at, { get: function () { asked++; return 9; }, configurable: true });
  return a;
}
var grown = [1, 2]; grown[5] = 6;
var far = [1, 2]; far[5000000] = 1;
var short = [1, 2, 3, 4]; short.length = 2;
var named = [1, 2, 3]; named.extra = 5; named[-1] = 7;
function args() { return arguments; }
var ARRAYS = [
  [], [4], [1, 2, 3], [0.5, -0, 1e300], [1073741824, -2147483648, 4294967295], [-0], [NaN, 1], [1, Infinity, -Infinity],
  [1, 2, "3"], ["a", "b"], [1, null, 2], [1, undefined, 2], [true, 1], [1, , 3], [1, 2, counted, 4], [counted, throwing],
  [1, [2], 3], getter(0), getter(3), grown, short, named, new Array(3), Object.freeze([5, 6]),
  new Uint8Array([1, 2, 255]), new Float64Array([0.5, 2]), "123", args(1, 2, 3), { length: 2, 0: 8, 1: 9 },
  { get length() { asked++; return 2; }, 0: 1, 1: 2 }, null, undefined,
  new Proxy([1, 2], { get: function (t, k) { asked++; return t[k]; } }),
];
function each(loop) {
  for (var i = 0; i < ARRAYS.length; i++) {
    asked = 0;
    try { put(loop(ARRAYS[i], [2, "1", undefined, counted][i % 4])); } catch (e) { put(e.name); }
    try { put(loop(ARRAYS[i], 2)); } catch (e) { put(e.name); }
    put(asked);
  }
}
`;

/** The typed arrays, whole and in part, and what looks like one, for `each`. */
const TYPED = `var KINDS = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
function changing(max, size, make) { var b = new ArrayBuffer(8, { maxByteLength: max }), a = make(b); new Uint8Array(b).fill(3); b.resize(size); return a; }
function detached() { var a = new Uint8Array([1, 2]); a.buffer.transfer(); return a; }
function owner() { var a = new Uint8Array([1, 2, 3]); Object.defineProperty(a, "length", { get: function () { asked++; return 2; } }); return a; }
class Sub extends Uint8Array {}
class Lies extends Uint8Array { get length() { asked++; return 5; } }
ARRAYS = [].concat(
  KINDS.map(function (K) { return new K([1.5, -1, 300, 70000, -0]); }),
  KINDS.map(function (K) { return new K([9, 1, 2, 3, 4]).subarray(1, 4); }),
  [new Float64Array([1, NaN, 3]), new Float32Array([0.1, Infinity]), new Uint8Array(0), new BigInt64Array([1n, 2n]), new BigUint64Array(0),
   detached(), owner(), new Sub([1, 2]), new Lies([1, 2]), Object.freeze(new Uint8Array(0)), [1, 2], [1, "2"], "12",
   changing(16, 12, function (b) { return new Uint8Array(b); }), changing(16, 5, function (b) { return new Uint16Array(b); }),
   changing(16, 3, function (b) { return new Uint8Array(b, 4); }), changing(16, 4, function (b) { return new Uint8Array(b, 2, 4); }),
   new Proxy(new Uint8Array([1, 2]), { get: function (t, k) { asked++; return t[k]; } })]);
`;

export const agreesOnEveryArray = (source: string): Promise<void> =>
  agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut);
/** The same for typed arrays of every kind, and for ones that answer in their own way. */
export const agreesOnEveryTypedArray = (source: string): Promise<void> => agreesOnEveryArray(TYPED + source);

/** How many loops the function `f(a, s)` with `body` has, after the declarations `more`. */
export async function loopsOf(body: string, more = ""): Promise<number> {
  const source = `var out = ""; var o = { a: [1, 2, 3] };
function f(a, s) { ${body} return s; }
${more}
out += f(o.a, 0); out += f("a", o);`;
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return watFunction(result.wat!, "f").match(/\(loop\b/g)?.length ?? 0;
}
