// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9074, #9660) Gives loops arrays of every kind and checks them against node.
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

export const agreesOnEveryArray = (source: string): Promise<void> =>
  agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut);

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
