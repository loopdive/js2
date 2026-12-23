// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8120 — on the Prepared path %TypedArray.prototype%'s reduce, reduceRight and lastIndexOf run Array.prototype's own
// algorithms over a TypedArray's elements; set writes an array-like's or a TypedArray's elements from an offset (a
// TypedArray on the receiver's own buffer through a clone), and copyWithin moves a range within the receiver. Each
// compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "reduce, reduceRight and lastIndexOf over a TypedArray's elements",
  async () =>
    agrees(`var a = new Int16Array([1, 2, 3, 2, 5]); var seen = "";
function t(f) { try { return f(); } catch (e) { return e.constructor.name; } }
var out = "" + a.reduce(function (p, v) { return p + v; }) + a.reduce(function (p, v, i) { return p + v * i; }, 10) +
  a.reduceRight(function (p, v) { return p + "," + v; }) + a.reduceRight(function (p, v) { return p - v; }, 0) + "|" +
  a.reduce(function (p, v, i, o) { seen += i + (o === a); return p; }, undefined) + seen + "|" +
  a.lastIndexOf(2) + a.lastIndexOf(2, 2) + a.lastIndexOf(2, -3) + a.lastIndexOf(9) + a.lastIndexOf(1, -6) +
  new Float64Array([NaN]).lastIndexOf(NaN) + new Float32Array([-0]).lastIndexOf(0) + "|" +
  t(function () { return new Int8Array(0).reduce(function () {}); }) +
  t(function () { return new Int8Array(0).reduceRight(function () {}); }) + new Int8Array(0).reduce(function () {}, 7) +
  t(function () { return a.reduce(); }) + t(function () { return Int8Array.prototype.reduce.call([1], function () {}); }) +
  t(function () { return Int8Array.prototype.lastIndexOf.call({ length: 1 }, 1); });`),
  SLOW,
);

it(
  "set from an array-like and from a TypedArray, at an offset, with its RangeErrors",
  async () =>
    agrees(`var a = new Int16Array(6); var log = "";
function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }
var r = a.set([1, 2.7, "3"], 1);
var src = { length: 2, get 0() { log += "0" + a[4]; return 9; }, get 1() { log += "1" + a[4]; return 8; } };
a.set(src, 4);
var out = r + a.join() + "|" + log + "|";
a.set(new Float64Array([1.5, -2, 300]), 0);
var u = new Uint8Array(4); u.set(new Int8Array([-1, 2]), 2); u.set({ length: 1, 0: { valueOf: function () { return 7; } } });
out += a.join() + "|" + u.join() + "|" + t(function () { a.set([1], -1); }) + t(function () { a.set([1, 2], 5); }) +
  t(function () { a.set(new Int8Array(7)); }) + t(function () { a.set([], Infinity); }) + t(function () { a.set(); }) +
  t(function () { a.set(null); }) + t(function () { a.set([1], NaN); }) + a[0] +
  t(function () { Int8Array.prototype.set.call([], []); }) + Int8Array.prototype.set.length;`),
  SLOW,
);

it(
  "set from a TypedArray on the receiver's own buffer reads every element before it writes one",
  async () =>
    agrees(`var buf = new ArrayBuffer(16);
var bytes = new Uint8Array(buf); for (var i = 0; i < 16; i++) bytes[i] = i;
var wide = new Uint16Array(buf, 0, 4); bytes.set(wide, 1);
var b2 = new Uint8Array(8); for (var j = 0; j < 8; j++) b2[j] = j * 10;
b2.set(b2.subarray(0, 5), 2);
var b3 = new Int8Array([1, 2, 3, 4, 5, 6]); b3.set(b3.subarray(2), 0);
var out = bytes.join() + "|" + b2.join() + "|" + b3.join();`),
  SLOW,
);

it(
  "copyWithin moves a range within the receiver, overlapping either way",
  async () =>
    agrees(`function c(args) { var a = new Int8Array([0, 1, 2, 3, 4, 5]); var r = a.copyWithin.apply(a, args); return (r === a) + a.join() + ";"; }
var log = "";
var a = new Float32Array([1.5, 2.5, 3.5, 4.5]);
a.copyWithin({ valueOf: function () { log += "t"; return 1; } }, { valueOf: function () { log += "s"; return 0; } },
  { valueOf: function () { log += "e"; return 3; } });
var out = c([0, 3]) + c([3, 0]) + c([1, 0, 4]) + c([0, 1, 5]) + c([-2, 0]) + c([0, -2, -1]) + c([2, 4, 1]) + c([9, 0]) +
  c([0, NaN]) + c([]) + a.join() + log + Int8Array.prototype.copyWithin.length;
try { Int8Array.prototype.copyWithin.call([1, 2], 0, 1); } catch (e) { out += e.constructor.name; }`),
  SLOW,
);

it(
  "set and copyWithin between one element type copy bytes, keeping a NaN's payload",
  async () =>
    agrees(`function hex(w) { return w + ","; }
var f = new Float32Array(3); var u = new Uint32Array(f.buffer); u[0] = 0x7fa00001; u[1] = 0xffc00123;
var g = new Float32Array(2); g.set(f.subarray(0, 2)); var v = new Uint32Array(g.buffer);
f.copyWithin(2, 0, 1);
var buf = new ArrayBuffer(16); var same = new Float32Array(buf); var w = new Uint32Array(buf); w[0] = 0x7fa00001;
same.set(same.subarray(0, 2), 1);
var d = new Float64Array(1); var dw = new Uint32Array(d.buffer); dw[0] = 1; dw[1] = 0x7ff00000;
var e = new Float64Array(1); e.set(d); var ew = new Uint32Array(e.buffer);
var out = hex(v[0]) + hex(v[1]) + hex(u[2]) + hex(w[1]) + hex(w[2]) + hex(ew[0]) + hex(ew[1]);`),
  SLOW,
);

it(
  "set of a String or String object source reads its characters",
  async () =>
    agrees(
      `var a = new Int8Array(4); a.set(Object("678"), 1); var out = a.join(); a.set("95"); out += "|" + a.join();`,
    ),
  SLOW,
);

it(
  "set of a String source in a program that holds no String object is refused by name",
  async () => {
    await abortsAtRunTime(
      `var a = new Int8Array(3); a.set("12");`,
      runnerOptions(),
      "%TypedArray%.prototype.set source needs an unheld primitive wrapper",
    );
  },
  SLOW,
);
