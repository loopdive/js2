// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8994 — four conversions the Prepared path left to the run-time abort: ToIntegerOrInfinity of a radix, the default order
// of two BigInt elements, ToPropertyKey of an object whose primitive is a Symbol, and ToPrimitive of a Symbol object.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const TRY = "function te(f) { try { return String(f()); } catch (e) { return e.name; } }";

it.each([
  [
    "a BigInt's radix",
    `var out = [0, 1, 2, 10.9, 36, 37, null, undefined, "16", NaN, -0.5, Infinity, true, Symbol(), 2n, {}].map(
  function (radix) { return te(function () { return 255n.toString(radix); }); }).join();`,
  ],
  [
    "a Number's radix, read through a value",
    `var f = Number.prototype.toString;
var out = [0, 2, 10.9, 36.5, 37, null, undefined, "16", NaN, Symbol(), 2n].map(
  function (radix) { return te(function () { return f.call(255, radix); }); }).join();`,
  ],
  [
    "a radix that is an object, converted once and after the receiver's check",
    `var log = []; var radix = { valueOf: function () { log.push("radix"); return 16; } };
var out = 255n.toString(radix) + te(function () { return BigInt.prototype.toString.call(1, radix); }) + log.join();`,
  ],
  [
    "the default order of BigInt elements, beyond 53 and 63 bits",
    `var signed = new BigInt64Array([3n, -(2n ** 63n), 9007199254740993n, 9007199254740992n, 0n, -1n, 3n]);
var unsigned = new BigUint64Array([2n ** 64n - 1n, 1n, 2n ** 63n, 0n]);
var out = (signed.sort() === signed) + signed.join() + "|" + unsigned.sort(undefined).join()
  + "|" + new Float64Array([1, NaN, 0, -0, -1]).sort().join();`,
  ],
  [
    "a key whose primitive is a Symbol: a read, a write, a delete and in",
    `var s = Symbol("s"), log = []; var key = { toString: function () { log.push("k"); return s; } };
var o = { [s]: 1, "Symbol(s)": 2 }; var out = String(o[key]); o[key] = 3; out += o[s];
out += (key in o) + "" + delete o[key] + (s in o) + o["Symbol(s)"] + log.join("");`,
  ],
  [
    "such a key in a literal, a class and Object's statics",
    `var s = Symbol(), key = { [Symbol.toPrimitive]: function (hint) { return hint === "string" ? s : 0; } };
class C { [key]() { return "m"; } static [key] = "f"; }
var o = { [key]: 5 }; var p = Object.defineProperty({}, key, { value: 6 });
var out = [o[s], new C()[s](), C[s], p[s], Object.hasOwn(p, key), Reflect.get(o, key), Object.keys(o).length].join();`,
  ],
  [
    "keys whose primitives are no Symbol, beside one",
    `var s = Symbol(); var o = { 1: "one", null: "null", x: "x", "[object Object]": "object", [s]: "s" };
var out = [1, null, { toString: function () { return "x"; } }, { toString: function () { return 1; } }, {}, s, [1]].map(
  function (key) { return o[key]; }).join() + te(function () { return o[{ toString: null, valueOf: null }]; });`,
  ],
  [
    "the conversion of a Symbol object, which calls Symbol.prototype's @@toPrimitive",
    `var s = Symbol("s"), w = Object(s); var o = { [s]: "s" }; var f = Symbol.prototype[Symbol.toPrimitive];
var out = [o[w], w == s, te(function () { return w + 0n; }), te(function () { return 0n * w; }),
  te(function () { return w + ""; }), te(function () { return +w; }), te(function () { return BigInt.asIntN(w, 0n); }),
  f.call(w) === s, f.call(s, "number") === s, te(function () { return f.call({}); }), f.name, f.length].join();`,
  ],
])("%s agrees with node", (_, program) => agreesWithNode(`${TRY}\n${program}`, true, runnerOptions()), 120_000);
