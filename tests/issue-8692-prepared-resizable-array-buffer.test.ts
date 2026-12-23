// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8692) A resizable ArrayBuffer (the `maxByteLength` option and `resize`, §25.1) on the Prepared path, and the views
// that follow its length, each against node.
import { afterEach, describe, expect, it } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
function make(n, m) { return new ArrayBuffer(n, { maxByteLength: m }); }
`;
const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#8692 resizable ArrayBuffers on the Prepared path", { timeout: SLOW }, () => {
  it("makes a resizable buffer, resizes it and refuses the other ones", () =>
    agrees(`
note("state", function () { var b = make(4, 8); return [b.byteLength, b.maxByteLength, b.resizable, b.detached].join(); });
note("resize too far", function () { return make(1, 2).resize(3); });
note("resize fixed", function () { return new ArrayBuffer(1).resize(1); });
note("fixed first", function () { var l = ""; try { new ArrayBuffer(1).resize({ valueOf: function () { l += "v"; } }); } catch (e) { l += e.name; } return l; });
note("over max", function () { return make(3, 2); });
note("order", function () { var l = ""; new ArrayBuffer({ valueOf: function () { l += "a"; return 1; } }, { get maxByteLength() { l += "b"; return { valueOf: function () { l += "c"; return 2; } }; } }); return l; });
note("undefined max", function () { return new ArrayBuffer(1, { maxByteLength: undefined }).resizable; });
note("no object", function () { return new ArrayBuffer(1, 7).resizable; });
note("resize value", function () { var f = ArrayBuffer.prototype.resize; return f.name + f.length; });
note("detached resize", function () { var b = make(1, 2); b.transfer(); return b.resize(1); });
note("transfer", function () { var b = make(2, 6); new Uint8Array(b)[1] = 7; var t = b.transfer(4); return [t.resizable, t.maxByteLength, new Uint8Array(t).join(), b.detached, b.resizable, b.maxByteLength].join(); });
note("transfer smaller", function () { var b = make(3, 6); new Uint8Array(b).fill(9); var t = b.transfer(1); t.resize(3); return new Uint8Array(t).join(); });
note("transfer far", function () { return make(2, 6).transfer(7); });
note("to fixed", function () { var b = make(2, 6); new Uint8Array(b)[1] = 7; var t = b.transferToFixedLength(); return [t.resizable, t.maxByteLength, t.byteLength, new Uint8Array(t).join()].join(); });
note("slice buffer", function () { var b = make(3, 8), s = b.slice(1); return [s.byteLength, s.resizable].join(); });
note("slice shrunk by its species", function () { var b = make(4, 8), t = new ArrayBuffer(4), v = new Uint8Array(t); v.fill(9); new Uint8Array(b).fill(1); b.constructor = {}; b.constructor[Symbol.species] = function () { b.resize(2); return t; }; b.slice(1); return v.join(); });
`));

  it("lets a view follow the length, or go out of bounds", () =>
    agrees(`
note("grow shrink", function () {
  var b = make(4, 8), v = new Uint8Array(b), f = new Uint8Array(b, 1, 2), d = new DataView(b, 2), s = "";
  for (var i = 0; i < 4; i++) v[i] = i + 1;
  function state() { s += [b.byteLength, v.length, v.join(""), f.length, f.byteOffset, f.byteLength].join() + "|"; try { s += d.byteLength; } catch (e) { s += e.name; } s += "/"; }
  state(); s += b.resize(8); state(); b.resize(2); state(); b.resize(1); state(); b.resize(0); state(); b.resize(5); state();
  return s;
});
note("odd tracking", function () { var b = make(5, 9), v = new Uint16Array(b); var a = v.length + "," + v.byteLength; b.resize(8); return a + "," + v.length + "," + v.byteLength; });
note("offset past", function () { return new Uint8Array(make(2, 6), 3); });
note("view length past", function () { return new DataView(make(2, 6), 1, 2); });
note("view read", function () { var b = make(4, 8), d = new DataView(b, 0, 4); b.resize(3); return d.getInt8(0); });
note("view grown while made", function () { var b = make(2, 6); return new DataView(b, 0, { valueOf: function () { b.resize(6); return 4; } }); });
note("view shrunk while made", function () { var b = make(4, 6); return new DataView(b, 0, { valueOf: function () { b.resize(2); return 4; } }); });
note("in", function () { var b = make(3, 8), v = new Uint8Array(b); var a = 4 in v; b.resize(5); return a + "," + (4 in v); });
note("elements of a view past the end", function () { var b = make(8, 8), v = new Uint8Array(b, 4); v[0] = 5; b.resize(2); v[0] = 6; var a = [v[0], v.length, v.byteOffset, 0 in v].join(); b.resize(8); return a + "|" + v[0] + "," + v.length + "," + v.byteOffset; });
note("every element type", function () { var b = make(8, 16), s = ""; [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array].forEach(function (C) { b.resize(8); var v = new C(b); b.resize(16); v[v.length - 1] = 7; s += v.length + ":" + v[v.length - 1] + ","; }); return s; });
note("typed array of a tracking one", function () { var b = make(3, 8), v = new Uint8Array(b); v[2] = 4; var w = new Uint16Array(v); b.resize(8); return w.join() + "|" + w.buffer.resizable; });
`));

  it("lets a TypedArray's methods meet a resize", () =>
    agrees(`
note("subarray", function () { var b = make(4, 8), s = new Uint8Array(b).subarray(1), u = new Uint8Array(b).subarray(1, 3); b.resize(8); return s.length + "," + u.length; });
note("slice shrinks", function () { var b = make(4, 8), v = new Float32Array(make(16, 16)), c = v.buffer; v.fill(3); return Array.prototype.join.call(v.slice(0, { valueOf: function () { c.resize(8); return 4; } })); });
note("copyWithin shrinks", function () { var b = make(6, 8), v = new Uint8Array(b); for (var i = 0; i < 6; i++) v[i] = i; v.copyWithin({ valueOf: function () { b.resize(4); return 0; } }, 2); return v.join(); });
note("copyWithin detached", function () { var b = make(4, 8), v = new Uint8Array(b); return v.copyWithin(0, { valueOf: function () { b.transfer(); return 1; } }); });
note("copyWithin detached, none left", function () { var b = make(4, 8), v = new Uint8Array(b); return v.copyWithin(0, { valueOf: function () { b.transfer(); return 4; } }) === v; });
note("copyWithin out of bounds", function () { var b = make(4, 8), v = new Uint8Array(b, 0, 4); return v.copyWithin(0, { valueOf: function () { b.resize(2); return 1; } }); });
note("fill shrinks", function () { var b = make(6, 8), v = new Uint8Array(b); v.fill({ valueOf: function () { b.resize(3); return 5; } }); return v.join(); });
note("oob method", function () { var b = make(6, 8), v = new Uint8Array(b, 2, 4); b.resize(3); return v.join(); });
note("iterate", function () { var b = make(3, 8), v = new Uint8Array(b), s = "", n = 0; for (var x of v) { s += x; if (n++ === 1) b.resize(5); } return s; });
note("set shrinks", function () { var b = make(4, 8), v = new Uint8Array(b); v.set({ length: 3, get 0() { b.resize(2); return 1; }, 1: 2, 2: 3 }); return v.join(); });
note("map after a resize", function () { var b = make(3, 8), v = new Uint8Array(b); v.fill(1); return v.map(function (x, i) { if (i === 0) b.resize(1); return x === undefined ? 9 : x + 1; }).join(); });
`));

  // Neither program names ArrayBuffer.prototype, as printing would, and the second makes no ArrayBuffer itself.
  it.each([
    [
      "a resizable buffer",
      `var u = new Uint8Array(new ArrayBuffer(2, { maxByteLength: 4 })), { resize } = u.buffer;
u.buffer.resize(4);
if (u.length !== 4 || !u.buffer.resizable || resize.name !== "resize") throw 1;`,
    ],
    [
      "a fixed one",
      `var u = new Uint8Array(2), name = "";
try { u.buffer.resize(1); } catch (e) { name = e.name; }
if (name !== "TypeError" || !("resize" in u.buffer) || Reflect.get(u.buffer, "resize").length !== 1) throw 1;`,
    ],
  ])("reaches resize through the buffer of a view on %s", async (_which, source) => {
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });
});
