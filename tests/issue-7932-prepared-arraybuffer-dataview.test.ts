// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7932 — on the Prepared path `ArrayBuffer` and `DataView` are realm constructors over native byte storage
// (§25.1, §25.3): construction with ToIndex and its RangeErrors, the length and offset getters, and DataView's
// eight element types read and written in either byte order, each conversion in the specification's order. Each
// compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
// A test262 script passes values the lib's signatures do not admit (`v.setInt32(o, {}, {})`).
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "construction, the getters and element reads and writes in both byte orders",
  async () =>
    agrees(`var b = new ArrayBuffer(8); var v = new DataView(b, 1, 6);
v.setInt16(0, -2); v.setUint8(2, 300); v.setFloat32(2, 1.5, true);
var w = new DataView(b);
w.setFloat64(0, Math.PI); var pi = w.getFloat64(0) === Math.PI; w.setFloat64(0, 0);
v.setInt16(0, -2); v.setFloat32(2, 1.5, true);
var out = b.byteLength + "|" + v.byteLength + "|" + v.byteOffset + "|" + (v.buffer === b) + "|" + v.getInt16(0) +
  "|" + v.getUint16(0, true) + "|" + v.getFloat32(2, true) + "|" + v.getUint8(5) + "|" + w.getUint32(1) +
  "|" + w.getInt32(1, true) + "|" + pi + "|" + new ArrayBuffer().byteLength + "|" + new DataView(b, 8).byteLength;`),
  SLOW,
);

it(
  "conversions run in the specification's order and integers wrap modulo their width",
  async () =>
    agrees(`var b = new ArrayBuffer(16); var v = new DataView(b); var log = "";
var o = { valueOf: function () { log += "v"; return 2; } };
v.setInt32(o, { valueOf: function () { log += "n"; return -1.9; } }, { });
v.setUint32(8, 4294967297.5); v.setInt8(12, 1e30); v.setInt8(13, NaN); v.setUint16(14, -1);
var out = log + "|" + v.getInt32(2, true) + "|" + v.getUint32(8) + "|" + v.getInt8(12) + "|" + v.getInt8(13) +
  "|" + v.getUint16(14) + "|" + v.getFloat64(0) + "|" + v.getInt8("1") + "|" + v.getInt8() + "|" + v.getUint8(1.9);`),
  SLOW,
);

it(
  "RangeErrors of lengths and offsets, TypeErrors of a wrong receiver, a missing buffer or a call without new",
  async () =>
    agrees(`function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor === RangeError ? "R" : e.constructor === TypeError ? "T" : "?"; } }
var b = new ArrayBuffer(4); var v = new DataView(b);
var out = t(function () { new ArrayBuffer(-1); }) + t(function () { new DataView(b, 5); }) +
  t(function () { new DataView(b, 1, 4); }) + t(function () { v.getInt32(1); }) + t(function () { v.getInt8(-1); }) +
  t(function () { v.setInt16(3, 1); }) + t(function () { new DataView({}); }) + t(function () { ArrayBuffer(1); }) +
  t(function () { v.getInt8.call(b, 0); }) + t(function () { v.getInt8(Infinity); }) +
  t(function () { new DataView(b, 4); }) + t(function () { DataView(b); }) + t(function () { new DataView(); });`),
  SLOW,
);

it(
  "the constructors and prototypes are ordinary realm objects",
  async () =>
    agrees(`var b = new ArrayBuffer(1); var v = new DataView(b);
var out = "" + (b instanceof ArrayBuffer) + (v instanceof DataView) + (DataView.prototype.constructor === DataView) +
  typeof DataView.prototype.getInt8 + DataView.length + ArrayBuffer.length + ArrayBuffer.name +
  DataView.prototype.setFloat64.length + DataView.prototype.getInt8.name + String(b) + String(v);`),
  SLOW,
);

it(
  "a resizable buffer and an unmodelled member are refused by name",
  async () => {
    await abortsAtRunTime(
      `var options = {}; var b = new ArrayBuffer(8, options);`,
      runnerOptions(),
      "ArrayBuffer options (a resizable buffer)",
    );
    await abortsAtRunTime(`var s = new ArrayBuffer(8).slice(2);`, runnerOptions());
  },
  SLOW,
);

// (#7978, #8403) The realm holds no TypedArray constructor of a later edition: constructing one is the ReferenceError
// of a name nothing binds. Node's fresh realm models this realm once its own Float16Array is dropped.
it(
  "constructs a TypedArray constructor of a later edition as the ReferenceError",
  () =>
    agreesWithNode(
      `var out = ""; try { new Float16Array(1); } catch (e) { out = e instanceof ReferenceError ? "R" : "?"; }`,
      true,
      runnerOptions(),
      (body) => freshRealmOut(`delete this.Float16Array;\n${body}`),
    ),
  SLOW,
);
