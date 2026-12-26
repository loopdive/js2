// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9494: fill of a typed array writes one element and copies its bytes. The programs compare with node.
// Node 24 or newer: node 22's own `fill` ignores the end where the start is `undefined`, and fills what a resizable
// buffer gained during the call, so two rows fail there although the program is right.
import { describe, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const PRELUDE = `var out = "";
function show(a) { for (var i = 0; i < a.length; i++) out += (Object.is(a[i], -0) ? "-0" : String(a[i])) + ","; out += ";"; }
function put(v) { out += String(v) + ";"; }
var KINDS = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
`;

const ROWS: readonly (readonly [title: string, source: string])[] = [
  [
    "every kind of value in every kind of array",
    `var values = [0, -0, 1.5, -1, 200, 300.5, 70000, 4294967297, 1e300, NaN, Infinity, -Infinity, 0.1, "7", "x", null, undefined, true, { valueOf: function () { out += "asked;"; return 3; } }];
for (var k = 0; k < KINDS.length; k++) for (var i = 0; i < values.length; i++) { var a = new KINDS[k](5); put(a.fill(values[i]) === a); show(a); }
show(new Float32Array(2).fill());
try { new Uint8Array(2).fill({ valueOf: function () { throw new RangeError(); } }); } catch (e) { put(e.name); }`,
  ],
  [
    "every range of short arrays, and what stands around a view",
    `for (var k = 1; k < KINDS.length; k += 2) for (var from = -10; from <= 10; from++) for (var to = -10; to <= 10; to += 1) {
  var whole = new KINDS[k](12).fill(1), a = whole.subarray(2, 10); a.fill(9, from, to); show(whole);
}
var places = [undefined, null, NaN, "2", 1.9, -1.9, Infinity, -Infinity, 4294967296, 4294967297, 1e300];
for (var i = 0; i < places.length; i++) for (var j = 0; j < places.length; j++) show(new Int16Array(6).fill(4, places[i], places[j]));`,
  ],
  [
    "arrays of up to 300 elements",
    `for (var k = 0; k < KINDS.length; k++) for (var n = 0; n <= 300; n += n < 20 ? 1 : 47) {
  var whole = new KINDS[k](n + 2), a = whole.subarray(1, n + 1).fill(100), right = 0;
  for (var i = 0; i < n; i++) right += a[i] === 100 ? 1 : 0;
  put(right === n && whole[0] === 0 && whole[n + 1] === 0);
}`,
  ],
  [
    "a buffer that a conversion detaches, shrinks or lets grow",
    `function during(max, change, offset, length) {
  for (var at = 0; at < 3; at++) for (var k = 1; k < KINDS.length; k += 2) {
    var buffer = new ArrayBuffer(48, max ? { maxByteLength: max } : undefined), a = new KINDS[k](buffer, offset, length);
    var given = [5, 1, 40]; given[at] = { valueOf: (function (v) { return function () { change(buffer); return v; }; })(given[at]) };
    try { a.fill(given[0], given[1], given[2]); show(a); } catch (e) { put(e.name); }
    try { show(new Uint8Array(buffer)); } catch (e) { put(e.name); }
  }
}
during(0, function (b) { b.transfer(); }, 0);
[0, 1, 8, 9, 16, 20, 80].forEach(function (n) {
  var change = function (b) { b.resize(n); }; during(80, change, 0); during(80, change, 8); during(80, change, 8, 2);
});`,
  ],
  [
    "shared buffers, a subclass, a length of its own, and the order of the conversions",
    `var shared = new SharedArrayBuffer(24); new Uint16Array(shared, 4, 5).fill(513, 1, -1); show(new Uint8Array(shared));
var growing = new SharedArrayBuffer(8, { maxByteLength: 64 }), view = new Int16Array(growing, 2);
view.fill(9, { valueOf: function () { growing.grow(32); return 1; } }); show(new Uint8Array(growing));
class Sub extends Uint16Array { get length() { return 1; } } var sub = new Sub(6); put(sub.fill(7, 1) === sub); show(new Uint16Array(sub.buffer));
var own = new Int32Array(5); Object.defineProperty(own, "length", { value: 2 }); own.fill(3); show(new Int32Array(own.buffer));
function told(name, v) { return { valueOf: function () { out += name; return v; } }; }
new Uint8Array(0).fill(told("v", 1), told("s", 0), told("e", 0)); show(new Uint8Array(4).fill(told("v", 1), told("s", 3), told("e", 1)));
[8, 16, 23, 40, 0].forEach(function (n) {
  var buffer = new ArrayBuffer(40, { maxByteLength: 80 }), big = new BigInt64Array(buffer, 8);
  try { big.fill({ valueOf: function () { buffer.resize(n); return -2n; } }, 1); } catch (e) { put(e.name); } show(new Uint8Array(buffer));
});`,
  ],
  [
    "arrays of BigInts, and receivers that are no typed arrays",
    `show(new BigInt64Array(5).fill(-3n, 1, 4)); show(new BigUint64Array(3).fill(-1n)); show(new BigInt64Array(3).fill(18446744073709551617n));
[function () { new BigInt64Array(2).fill(1); }, function () { new Uint8Array(2).fill(1n); }, function () { new BigInt64Array(0).fill(1); },
  function () { Uint8Array.prototype.fill.call([1], 1); }, function () { Uint8Array.prototype.fill.call(undefined, 1); }]
  .forEach(function (f) { try { f(); put("none"); } catch (e) { put(e.name); } });
var f = Uint8Array.prototype.fill; show(f.call(new Uint8Array(3), 2, 1)); show(f.apply(new Float64Array(3), [0.5, 0, 2])); show(Array.prototype.fill.call(new Uint8Array(3), 6, 1));`,
  ],
];

describe.each(BACKENDS)("#9494 fill of typed arrays on %s", (backend) => {
  it.each(ROWS)(
    "%s",
    { timeout: 300_000 },
    async (_, source) =>
      void (await agreesWithNode(
        PRELUDE + source,
        false,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      )),
  );
});
