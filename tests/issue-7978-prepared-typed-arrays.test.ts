// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7978 — on the Prepared path the nine ES2015 TypedArray constructors are realm constructors of the buffer family
// (§23.2): values, construction from a length, an array-like, an Array, another TypedArray or a buffer window, the
// integer-indexed element reads and writes with each element type's conversion, and %TypedArray.prototype%'s
// getters. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "construction, element reads and writes and every element type's conversion",
  async () =>
    agrees(`var x = new Int8Array(4); x[1] = 300; x[2] = -129.7;
var f = new Float64Array([1.5, 2, "3"]); var g = new Float32Array([1.1]);
var u = new Uint8ClampedArray([300, 2.5, 3.5, -1, NaN, 254.5]);
var w = new Uint32Array([-1, 4294967297.5]); var s = new Int16Array({ length: 2, 0: 40000, 1: "7" });
var c = new Uint16Array(s);
var out = x.length + "|" + x[0] + x[1] + "|" + x[2] + "|" + x[9] + "|" + f[0] + f[2] + "|" + (g[0] === Math.fround(1.1)) +
  "|" + u[0] + "," + u[1] + "," + u[2] + "," + u[3] + "," + u[4] + "," + u[5] + "|" + w[0] + "," + w[1] + "|" + s[0] +
  "," + s[1] + "|" + c[0] + "|" + new Int32Array().length + "|" + new Float64Array(2.9).length;`),
  SLOW,
);

it(
  "views on a buffer, the getters and the RangeErrors of a window the buffer cannot hold",
  async () =>
    agrees(`function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor === RangeError ? "R" : e.constructor === TypeError ? "T" : "?"; } }
var b = new ArrayBuffer(8); var v = new Int16Array(b, 2); var w = new Uint32Array(b, 4, 1); w[0] = -1;
var out = v.length + "|" + v.byteOffset + "|" + v.byteLength + "|" + (v.buffer === b) + "|" + new Uint8Array(b)[7] +
  "|" + v[2] + "|" + new Float64Array(3).buffer.byteLength + "|" + t(function () { new Int32Array(b, 1); }) +
  t(function () { new Int32Array(b, 4, 2); }) + t(function () { new Int16Array(new ArrayBuffer(3)); }) +
  t(function () { new Int8Array(b, 9); }) + t(function () { new Int8Array(-1); }) + t(function () { Int8Array(1); });`),
  SLOW,
);

it(
  "the constructors are values: in arrays, passed to functions and constructed through them",
  async () =>
    agrees(`var cs = [Float64Array, Float32Array, Int32Array, Int16Array, Int8Array, Uint32Array, Uint16Array, Uint8Array, Uint8ClampedArray];
function make(C, n) { return new C(n); }
var out = "";
for (var i = 0; i < cs.length; i++) {
  var a = make(cs[i], 2); a[0] = 1.5;
  out += cs[i].name + cs[i].BYTES_PER_ELEMENT + cs[i].length + a.length + a[0] + a.BYTES_PER_ELEMENT +
    Object.prototype.toString.call(a) + (Object.getPrototypeOf(cs[i]) === Object.getPrototypeOf(Int8Array)) +
    (Object.getPrototypeOf(cs[i].prototype) === Object.getPrototypeOf(Int8Array.prototype)) + ",";
}`),
  SLOW,
);

it(
  "an unmodelled method and an iterable that is no Array are refused by name",
  async () => {
    await abortsAtRunTime(`function f(a) { a.sort(); } f(new Int8Array(2));`, runnerOptions());
    await abortsAtRunTime(
      `var o = {}; o[Symbol.iterator] = function () { return [][Symbol.iterator](); }; var a = new Int8Array(o);`,
      runnerOptions(),
      "a TypedArray: an iterable object the realm does not iterate",
    );
  },
  SLOW,
);

it(
  "integer-indexed keys: ToNumber before the write, canonical numeric keys name no ordinary property, own tags",
  async () =>
    agrees(`var a = new Int8Array(3); var log = "";
a[0] = "5"; a[1] = { valueOf: function () { log += "v"; return 7; } }; a[5] = { valueOf: function () { log += "w"; return 1; } };
a[-1] = 1; a[1.5] = 2; a["-0"] = 3; a[4294967295] = 4; a["01"] = 9; a["1e21"] = 5;
var src = [1, 2]; var copy = new Int8Array(src);
var fn = new Int16Array(function (p, q) {});
var out = a[0] + "," + a[1] + "," + log + "|" + a[-1] + a[1.5] + a["-0"] + a[4294967295] + a["1e21"] + a["01"] + "|" +
  (0 in a) + (5 in a) + ("-0" in a) + a.hasOwnProperty(2) + a.hasOwnProperty(3) + (delete a[5]) + "|" + copy[1] +
  "|" + fn.length + "|" + Object.prototype.toString.call(Int8Array.prototype) + Object.prototype.toString.call(Float64Array.prototype);`),
  SLOW,
);

it(
  "an internal method the realm does not model on a TypedArray is refused by name",
  async () => {
    for (const source of [
      `Object.keys(new Int8Array(3));`,
      `Object.getOwnPropertyDescriptor(new Int8Array(3), 0);`,
      `Object.defineProperty(new Int8Array(3), "0", { value: 5 });`,
      `Object.create(new Int8Array(1));`,
    ])
      expect(await abortsAtRunTime(source, runnerOptions())).toBe(
        "__realm_buffer_typed-array-internal-method-the-realm-does-not-model",
      );
  },
  SLOW,
);
