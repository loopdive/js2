// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8168 — on the Prepared path a buffer is detached by the Test262 host's hook (DetachArrayBuffer, §25.1.3.5): a host
// without `structuredClone` calls the private entry `__js2wasm_detach_array_buffer` (`scripts/test262-fyi-runtime.js`),
// Node transfers the buffer. A DataView then throws, a TypedArray is out of bounds; ArrayBuffer.isView (§25.1.5.1) is a
// realm static. The legacy marker `__detached__` is an ordinary property on this path.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());
/** The Test262 host's `$262.detachArrayBuffer`, as `scripts/test262-fyi-runtime.js` writes it. */
const DETACH = `function detach(b) {
  if (typeof structuredClone !== "function") {
    try { __js2wasm_detach_array_buffer(b); } catch (e) {
      if (!(e instanceof ReferenceError) || e.message.indexOf("__js2wasm_detach_array_buffer") === -1) throw e;
      b.__detached__ = true;
    }
    return;
  }
  structuredClone(b, { transfer: [b] });
}
function kind(f) { try { f(); return "none"; } catch (e) { return e instanceof TypeError ? "T" : e instanceof RangeError ? "R" : "?"; } }
`;

it(
  "a detached buffer: DataView's accesses throw after the conversions, before the bounds",
  async () =>
    agrees(`${DETACH}var b = new ArrayBuffer(8); var v = new DataView(b, 2); var log = "";
var o = { valueOf: function () { log += "i"; return 100; } };
detach(b);
var out = b.byteLength + "|" + (v.buffer === b) + "|" + kind(function () { v.getInt16(o); }) +
  kind(function () { v.setFloat64(o, { valueOf: function () { log += "n"; return 1; } }); }) +
  kind(function () { v.getUint8(-1); }) + kind(function () { new DataView(b); }) +
  kind(function () { new DataView(b, -1); }) + "|" + log;`),
  SLOW,
);

// The specification answered with a TypeError before (#10096), and node still does.
it(
  "a detached buffer: a DataView's length and offset are 0",
  async () =>
    agreesWithNode(
      `${DETACH}var v = new DataView(new ArrayBuffer(8), 2, 4); var before = v.byteLength + "," + v.byteOffset;
detach(v.buffer);
var out = before + "|" + v.byteLength + "," + v.byteOffset;`,
      true,
      runnerOptions(),
      () => "4,2|0,0",
    ),
  SLOW,
);

it(
  "a detached buffer: a TypedArray is out of bounds, its methods throw, its elements read undefined",
  async () =>
    agrees(`${DETACH}var t = new Int16Array([1, 2, 3]); var u = new Uint8Array(t.buffer, 2); var log = "";
var b = { valueOf: function () { log += "b"; return 0; } };
var e = { valueOf: function () { log += "e"; return 1; } };
detach(t.buffer);
var seen = "";
var out = t.length + "," + t.byteLength + "," + t.byteOffset + "," + u.length + "," + u.byteOffset + "|" + t[0] +
  ("0" in t) + (t.buffer.byteLength) + "|" + kind(function () { t[0] = 5; }) + t[0] + "|" +
  kind(function () { t.every(function () { return true; }); }) + kind(function () { t.fill(1); }) +
  kind(function () { t.keys(); }) + kind(function () { t.join(); }) +
  kind(function () { for (var x of t) seen += x; }) + kind(function () { new Int8Array(t); }) +
  kind(function () { t.subarray(b, e); }) + kind(function () { new Int8Array(t.buffer); }) + "|" + log + seen;`),
  SLOW,
);

it(
  "set tests the bounds after the offset, and detaching in a callback leaves the rest of the walk",
  async () =>
    agrees(`${DETACH}var t = new Uint8Array(4); var src = new Uint8Array(2); var log = "";
var out = kind(function () { t.set([1], { valueOf: function () { log += "o"; detach(t.buffer); return 0; } }); }) +
  kind(function () { new Uint8Array(4).set(src, { valueOf: function () { detach(src.buffer); return 0; } }); });
var w = new Float64Array([1, 2, 3]); var visits = "";
w.forEach(function (x, i) { visits += x; if (i === 0) detach(w.buffer); });
var r = new Int8Array([1, 2, 3]);
var sum = r.reduce(function (acc, x, i) { if (i === 1) detach(r.buffer); return acc + "," + x; });
out += "|" + log + "|" + visits + "|" + w.length + "|" + sum;`),
  SLOW,
);

it(
  "slice and fill test the bounds after their conversions",
  async () =>
    agrees(`${DETACH}var t = new Int8Array([1, 2, 3, 4]); var u = new Int8Array([1, 2]); var w = new Int8Array(4);
var detaching = function (x, n) { return { valueOf: function () { detach(x.buffer); return n; } }; };
var out = kind(function () { t.slice(detaching(t, 1)); }) + kind(function () { return u.slice(detaching(u, 0), 0).length; }) +
  kind(function () { w.fill(detaching(w, 7)); }) + "|" + t.length + "," + u.length + "," + w.length;`),
  SLOW,
);

it(
  "the legacy marker is an ordinary property, of a buffer too, and ArrayBuffer.isView tests for a view",
  async () =>
    agrees(`function mark(x) { x.__detached__ = true; } var o = {}; mark(o); var a = []; mark(a);
var b = new ArrayBuffer(4); var v = new DataView(b); b.__detached__ = true; var k = "__detached__"; var c = new ArrayBuffer(2);
c[k] = 1; var f = ArrayBuffer.isView;
var out = o.__detached__ + "," + a.__detached__ + "|" + b.byteLength + "," + b.__detached__ + "," + v.getUint8(3) + "," +
  c.byteLength + "," + c[k] + "," + Object.keys(b).join() + "|" + [ArrayBuffer.isView(v), ArrayBuffer.isView(b),
  f(new Int8Array(b)), ArrayBuffer.isView(), ArrayBuffer.isView({}), ArrayBuffer.isView("x"), ArrayBuffer.isView(null),
  ArrayBuffer.isView.length, ArrayBuffer.isView.name, typeof ArrayBuffer.isView].join();`),
  SLOW,
);

it(
  "copies the selected bytes into independent storage and preserves species side effects",
  async () =>
    agrees(`var b = new ArrayBuffer(6); var v = new DataView(b); v.setUint8(1, 21); v.setUint8(2, 22);
 var saved = ArrayBuffer.prototype.slice;
 var c = saved.call(b, -5.8, 3.9);
 var log = "";
 b.constructor = { [Symbol.species]: function(n) { log += n; v.setUint8(1, 99); return new ArrayBuffer(n + 1); } };
 var x = b.slice({valueOf: function(){ log += "s"; return 1; }}, {valueOf: function(){ log += "e"; return 3; }});
 var a = new DataView(c), z = new DataView(x);
 var out = log + "|" + c.byteLength + "|" + a.getUint8(0) + "|" + a.getUint8(1) + "|" + x.byteLength + "|" + z.getUint8(0) + "|" + z.getUint8(2);`),
  SLOW,
);

it(
  "checks detachment before conversion and again after species construction",
  async () =>
    agrees(`${DETACH}var a = new ArrayBuffer(3), b = new ArrayBuffer(3), d = new ArrayBuffer(3);
 var log = ""; detach(a);
 var first = kind(function(){ a.slice({valueOf: function(){log += "bad";return 1;}}); });
 b.constructor = { [Symbol.species]: function(n){log += n;detach(b);return new ArrayBuffer(n);} };
 var second = kind(function(){b.slice(1);});
 d.constructor = { [Symbol.species]: function(n){var r = new ArrayBuffer(n);detach(r);return r;} };
 var out = first + second + kind(function(){d.slice();}) + log;`),
  SLOW,
);
