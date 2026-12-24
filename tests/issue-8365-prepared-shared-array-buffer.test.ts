// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8365) SharedArrayBuffer (§25.2) on the Prepared path: creation, its getter and `slice`, the brand that keeps it
// apart from ArrayBuffer both ways, and DataView and the TypedArrays over it, each against node.
import { afterEach, describe, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
`;
const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#8365 SharedArrayBuffer on the Prepared path", { timeout: SLOW }, () => {
  it("creates, measures and slices a shared buffer", () =>
    agrees(`
var tag = Object.prototype.toString;
note("typeof", function () { return typeof SharedArrayBuffer; });
note("length", function () { return SharedArrayBuffer.length + SharedArrayBuffer.name; });
note("byteLength", function () { return new SharedArrayBuffer(8).byteLength; });
note("none", function () { return new SharedArrayBuffer().byteLength; });
note("text", function () { return new SharedArrayBuffer("3").byteLength; });
note("negative", function () { return new SharedArrayBuffer(-1); });
note("huge", function () { return new SharedArrayBuffer(7 * 1125899906842624); });
note("call", function () { return SharedArrayBuffer(1); });
note("tag", function () { return tag.call(new SharedArrayBuffer(1)); });
note("proto", function () {
  return Object.getPrototypeOf(new SharedArrayBuffer(1)) === SharedArrayBuffer.prototype;
});
note("instance", function () {
  var b = new SharedArrayBuffer(1);
  return [b instanceof SharedArrayBuffer, b instanceof ArrayBuffer, b.constructor === SharedArrayBuffer].join();
});
note("species", function () { return SharedArrayBuffer[Symbol.species] === SharedArrayBuffer; });
note("isView", function () { return ArrayBuffer.isView(new SharedArrayBuffer(1)); });
note("slice", function () {
  var b = new SharedArrayBuffer(8);
  new Uint8Array(b).set([1, 2, 3, 4, 5, 6, 7, 8]);
  var s = b.slice(2, -2);
  return tag.call(s) + s.byteLength + ":" + new Uint8Array(s).join() + (s === b);
});
note("slice-order", function () {
  var log = "";
  var b = new SharedArrayBuffer(8);
  b.constructor = {};
  b.constructor[Symbol.species] = function (n) { log += "c" + n; return new SharedArrayBuffer(n); };
  b.slice({ valueOf: function () { log += "s"; return 1; } }, { valueOf: function () { log += "e"; return 4; } });
  return log;
});
`));

  it("makes the object of a subclass, and ignores options that are no object", () =>
    agrees(`
class S extends SharedArrayBuffer { twice() { return this.byteLength * 2; } }
class T extends S {}
note("subclass", function () {
  var t = new T(8);
  return [t.byteLength, t.twice(), new S().byteLength, new Uint8Array(t).length, t instanceof T].join();
});
note("prototype", function () { return Object.getPrototypeOf(new T(1)) === T.prototype; });
note("options", function () {
  return [undefined, null, 1].map(function (o) { return new SharedArrayBuffer(4, o).byteLength; }).join();
});
`));

  it("keeps the two buffers apart", () =>
    agrees(`
var shared = new SharedArrayBuffer(4), plain = new ArrayBuffer(4);
var get = function (C) { return Object.getOwnPropertyDescriptor(C.prototype, "byteLength").get; };
note("shared getter", function () { return get(SharedArrayBuffer).call(shared); });
note("shared getter of plain", function () { return get(SharedArrayBuffer).call(plain); });
note("plain getter of shared", function () { return get(ArrayBuffer).call(shared); });
note("getter of view", function () { return get(SharedArrayBuffer).call(new Uint8Array(shared)); });
note("shared slice of plain", function () { return SharedArrayBuffer.prototype.slice.call(plain); });
note("plain slice of shared", function () { return ArrayBuffer.prototype.slice.call(shared); });
note("slice of nothing", function () { return SharedArrayBuffer.prototype.slice.call(undefined); });
function speciesOf(answer) {
  var b = new SharedArrayBuffer(8);
  b.constructor = {};
  b.constructor[Symbol.species] = function () { return answer === undefined ? b : answer; };
  return function () { return b.slice(0, 4).byteLength; };
}
note("species plain", speciesOf(plain));
note("species same", speciesOf(undefined));
note("species small", speciesOf(new SharedArrayBuffer(3)));
note("species large", speciesOf(new SharedArrayBuffer(12)));
note("ordinary", function () { var o = { growable: 1 }; return [o.growable, {}.growable].join(); });
`));

  it("views a shared buffer", () =>
    agrees(`
var b = new SharedArrayBuffer(16);
note("view", function () {
  var v = new DataView(b, 4, 8);
  v.setInt32(0, -2, true);
  return [v.byteLength, v.byteOffset, v.buffer === b, v.getUint8(0), v.getInt32(0, true)].join();
});
note("typed", function () {
  var i = new Int32Array(b), u = new Uint8Array(b, 4, 2);
  return [i.length, i[1], u.length, u[0], i.buffer === b].join();
});
note("same bytes", function () {
  var x = new Int16Array(b), y = new Int16Array(b);
  x[0] = 77;
  return y[0];
});
note("copy", function () {
  var c = new Int32Array(new Int32Array(b));
  return [c.length, c[1], Object.prototype.toString.call(c.buffer)].join();
});
note("subarray", function () { return new Int32Array(b).subarray(1, 2).buffer === b; });
note("typed slice", function () { return Object.prototype.toString.call(new Int32Array(b).slice(1).buffer); });
note("past", function () { return new DataView(b, 17); });
note("misaligned", function () { return new Int32Array(b, 3); });
note("too long", function () { return new Int32Array(b, 8, 3); });
note("no buffer", function () { return new DataView({}); });
`));
});
