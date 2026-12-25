// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9475: set, slice, copyWithin and the constructors copy the bytes of a typed array at once where the element types are
// the same, and one element after the other where they are not. The programs compare both with node.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watCallTargets, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `var out = "";
function put(v) { out += (Object.is(v, -0) ? "-0" : String(v)) + ";"; }
function show(a) { for (var i = 0; i < a.length; i++) out += (Object.is(a[i], -0) ? "-0" : String(a[i])) + ","; put(a.length); }
function attempt(f) { try { var r = f(); if (r && typeof r === "object") show(r); else put(r); } catch (e) { put(e.name); } }
var bytes = function () { return new Uint8Array([1, 2, 3, 4, 5, 6, 250, 255]); };
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "every pair of kinds",
    `var kinds = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
for (var k = 0; k < kinds.length; k++) for (var m = 0; m < kinds.length; m++) {
  var from = new kinds[m]([1.5, -1, 300, 70000, -0, NaN]);
  show(new kinds[k](from)); var to = new kinds[k](8); to.set(from, 1); show(to);
}
for (var k = 0; k < kinds.length; k++) { var a = new kinds[k]([1, 2, 3, 4, 5]); show(a.slice(1, 4)); show(a.slice(-2)); show(a.slice(3, 1)); show(a.copyWithin(1, 0, 3)); show(a.copyWithin(0, 2)); }`,
  ],
  [
    "views of one buffer that overlap",
    `for (var k = 0; k < 6; k++) {
  var a = bytes(); a.set(a.subarray(k, k + 3), 2); show(a);
  var b = bytes(); b.set(b.subarray(1, 4), k); show(b);
  var c = bytes(); c.copyWithin(k, 1, 5); show(c); c.copyWithin(1, k, k + 4); show(c);
  var d = bytes(), w = new Uint16Array(d.buffer, 2, 2); attempt(function () { d.set(w, k); return d; }); attempt(function () { w.set(d.subarray(k, k + 2)); return d; });
  var i = new Int8Array(d.buffer); d.set(i.subarray(k, k + 2), 3); show(d);
}`,
  ],
  [
    "places outside, and empty ranges",
    `var offsets = [0, -0, 1, 5, 6, -1, 1.9, NaN, Infinity, "2", undefined, null];
for (var k = 0; k < offsets.length; k++) attempt(function () { var a = new Uint8Array(8); a.set(new Uint8Array([7, 8, 9]), offsets[k]); return a; });
for (var k = 0; k < offsets.length; k++) for (var m = 0; m < offsets.length; m++) { show(bytes().slice(offsets[k], offsets[m])); show(bytes().copyWithin(offsets[k], offsets[m], 7)); }
var none = new Uint8Array(0); none.set(none); none.copyWithin(0, 0); show(none.slice()); show(new Uint8Array(none)); var full = bytes(); full.set(none, 8); show(full);`,
  ],
  [
    "a species of its own, on the same buffer too",
    `var shared = bytes(), shift = 0, Kind = Uint8Array;
class Own extends Uint8Array { static get [Symbol.species]() { return function (n) { return new Kind(shared.buffer, shift, Math.min(n, 4)); }; } }
for (var k = 0; k < 4; k++) { shift = k; shared.set([1, 2, 3, 4, 5, 6, 7, 8]); attempt(function () { return new Own(shared.buffer, 1, 4).slice(0, 4); }); show(shared); }
Kind = Int8Array; shift = 2; attempt(function () { return new Own(shared.buffer, 1, 4).slice(0, 4); }); show(shared);
Kind = Float32Array; shift = 0; attempt(function () { return new Own(shared.buffer, 1, 2).slice(0, 2); });`,
  ],
  [
    "detached buffers, also in the middle of a call",
    `function gone() { var a = bytes(); a.buffer.transfer(); return a; }
attempt(function () { return gone().slice(); }); attempt(function () { return gone().copyWithin(0, 1); }); attempt(function () { return new Uint8Array(gone()); });
attempt(function () { var a = bytes(); a.set(gone()); return a; }); attempt(function () { gone().set(bytes()); }); attempt(function () { gone().set(gone()); });
function detaching(a, n) { return { valueOf: function () { a.buffer.transfer(); return n; } }; }
attempt(function () { var a = bytes(); return a.copyWithin(detaching(a, 1), 0, 3); }); attempt(function () { var a = bytes(); return a.copyWithin(detaching(a, 1), 8); });
attempt(function () { var a = bytes(); return a.slice(detaching(a, 1)); }); attempt(function () { var a = bytes(); return a.slice(detaching(a, 8)); });
attempt(function () { var a = bytes(); a.set(new Uint8Array(3), detaching(a, 1)); return a; });`,
  ],
  [
    "sources that are no typed arrays",
    `var asked = 0;
attempt(function () { var a = bytes(); a.set([9, "8", null, undefined, 1.5], 1); return a; });
attempt(function () { var a = bytes(); a.set({ length: 2, get 0() { asked++; a[1] = 77; return 5; }, 1: 6 }); return a; }); put(asked);
attempt(function () { return new Uint8Array({ length: 3, 1: 4 }); }); attempt(function () { return new Uint8Array(new Set([1, 2])); });
attempt(function () { return bytes().toSorted(function (x, y) { return y - x; }); }); attempt(function () { return bytes().filter(function (x) { return x & 1; }); }); attempt(function () { return bytes().with(2, 99); });`,
  ],
  [
    "the bits of a NaN",
    `var words = new Uint32Array([0x7ff00001, 0x7ff80123, 0xffc00001, 0x7f800001]), floats = new Float32Array(words.buffer), doubles = new Float64Array(words.buffer);
show(new Uint32Array(new Float32Array(floats).buffer)); show(new Uint32Array(floats.slice().buffer)); show(new Uint32Array(doubles.slice().buffer));
var to = new Float32Array(5); to.set(floats, 1); show(new Uint32Array(to.buffer)); floats.copyWithin(1, 0); show(words);`,
  ],
  [
    "buffers that change their size in the middle of a call",
    `function resizing(b, size, n) { return { valueOf: function () { b.resize(size); return n; } }; }
var sizes = [0, 2, 3, 5, 8, 12];
for (var k = 0; k < sizes.length; k++) for (var fixed = 0; fixed < 2; fixed++) {
  var make = function () { var b = new ArrayBuffer(8, { maxByteLength: 16 }), a = fixed ? new Uint8Array(b, 0, 8) : new Uint8Array(b); a.set(bytes()); return a; };
  attempt(function () { var a = make(); return a.copyWithin(resizing(a.buffer, sizes[k], 1), 0, 6); }); attempt(function () { var a = make(); return a.copyWithin(0, 2, resizing(a.buffer, sizes[k], 7)); });
  attempt(function () { var a = make(); return a.slice(resizing(a.buffer, sizes[k], 1)); }); attempt(function () { var a = make(); a.set(new Uint8Array([7, 8]), resizing(a.buffer, sizes[k], 1)); return a; });
}`,
  ],
  [
    "BigInt arrays",
    `var a = new BigInt64Array([1n, -2n, 3n]); show(a.slice(1)); show(new BigInt64Array(a)); show(new BigUint64Array(a)); a.set(a.subarray(0, 2), 1); show(a); a.copyWithin(0, 1); show(a);
var u = new BigUint64Array(3); u.set(a); show(u); attempt(function () { bytes().set(a); }); attempt(function () { a.set(new Uint8Array(2)); }); attempt(function () { return new Uint8Array(a); });`,
  ],
];

const optionsOf = (backend: "wasmgc" | "linear") => ({ ...runnerOptions(), ...laneOptions(backend) });

describe.each(["wasmgc", "linear"] as const)("#9475 copies by the methods on %s", (backend) => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, false, optionsOf(backend), freshRealmOut);
    },
    SLOW,
  );
});

it(
  "#9475 the methods and the constructor try to copy at once",
  async () => {
    for (const call of ["a.set(b)", "a.slice(1)", "a.copyWithin(1, 0)", "new Uint8Array(a)"]) {
      const source = `var a = new Uint8Array(4), b = new Uint8Array(4), out = ${call};`;
      const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(wat!).some((name) => name.includes("typed-array-copy"))).toBe(true);
      expect(watCallTargets(wat!, wat!).some((name) => name.includes("typed-array-copy"))).toBe(true);
    }
  },
  SLOW,
);
