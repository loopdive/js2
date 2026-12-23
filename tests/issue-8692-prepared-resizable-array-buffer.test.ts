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
note("option stored", function () { var o = {}; o.maxByteLength ||= 3; var p = {}; [p.maxByteLength] = [4]; return new ArrayBuffer(1, o).maxByteLength + "," + new ArrayBuffer(1, p).maxByteLength; });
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
note("set of a source that grows", function () { var b = make(2, 16), v = new Uint8Array(b); v.set({ get length() { b.resize(8); return 5; }, 0: 1 }); return v.join(); });
note("set of a source that shrinks", function () { var b = make(6, 16), v = new Uint8Array(b); v.set({ get length() { b.resize(2); return 5; }, 0: 1, 1: 2, 4: 3 }); return v.join(); });
note("set of a source that detaches", function () { var b = new ArrayBuffer(4), v = new Uint8Array(b); v.set({ get length() { b.transfer(); return 3; }, 0: 1 }); return v.length; });
note("set shrinks", function () { var b = make(4, 8), v = new Uint8Array(b); v.set({ length: 3, get 0() { b.resize(2); return 1; }, 1: 2, 2: 3 }); return v.join(); });
note("map after a resize", function () { var b = make(3, 8), v = new Uint8Array(b); v.fill(1); return v.map(function (x, i) { if (i === 0) b.resize(1); return x === undefined ? 9 : x + 1; }).join(); });
`));

  it("checks the lengths before and after the read of newTarget's prototype", () =>
    agrees(`
var log, act = function () {};
var target = Object.defineProperty(function () {}.bind(), "prototype", { get: function () { log += "p"; act(); return DataView.prototype; } });
function logged(construct) { log = ""; try { log += construct(); } catch (e) { log += e.name; } return log; }
note("length above the maximum", function () { return logged(function () { return typeof Reflect.construct(ArrayBuffer, [1, { maxByteLength: 0 }], target); }); });
note("length below it", function () { return logged(function () { return typeof Reflect.construct(ArrayBuffer, [1, { maxByteLength: 2 }], target); }); });
[1, 4, 8].forEach(function (n) { [[0, 2], [2, 1], [2, undefined], [0, 4]].forEach(function (rest) {
  note(n + ":" + rest, function () {
    var b = make(4, 8);
    act = function () { b.resize(n); };
    return logged(function () { return Reflect.construct(DataView, [b, rest[0], rest[1]], target).byteLength; });
  });
}); });
`));

  // Node throws a TypeError here, the specification (§25.4.3.4 step 5) a RangeError.
  it("refuses an Atomics access to an element that a conversion cut off", async () => {
    const calls = ["store(v, 3, o)", "add(v, 3, o)", "compareExchange(v, 3, 0, o)", "load(v, o)", "store(v, 1, o)"];
    const program = calls
      .map(
        (call) => `note("${call}", function () { var b = make(16, 16), v = new Int32Array(b);
  var o = { valueOf: function () { b.resize(8); return 3; } }; return Atomics.${call} + "," + v.join(); });`,
      )
      .join("\n");
    const answer = `${calls
      .slice(0, 4)
      .map((call) => `${call}!RangeError;`)
      .join("")}store(v, 1, o)=3,0,3;`;
    const source = `${PRELUDE}${program}\nif (out !== ${JSON.stringify(answer)}) throw out;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });

  it("refuses preventExtensions of a view on a resizable buffer", () =>
    agrees(`
var views = [new Uint8Array(make(2, 4)), new Uint8Array(make(2, 4), 0, 1), new Uint8Array(make(2, 2)), new Uint8Array(new ArrayBuffer(2)), new DataView(make(2, 4)), make(2, 4), {}];
for (var i = 0; i < views.length; i++) (function (v, i) {
  note("Reflect" + i, function () { return Reflect.preventExtensions(v); });
  note("Object" + i, function () { return Object.preventExtensions(v) === v; });
  note("extensible" + i, function () { return Object.isExtensible(v); });
})(views[i], i);
note("proxy", function () { return Reflect.preventExtensions(new Proxy(views[0], {})); });
note("proxy object", function () { return Object.preventExtensions(new Proxy(views[0], {})); });
note("value", function () { return [views[1]].map(Object.preventExtensions); });
`));

  it("reads the options of a Proxy", () =>
    agrees(`
note("trap", function () { return new ArrayBuffer(1, new Proxy({}, { get: function (t, k) { return k === "maxByteLength" ? 5 : undefined; } })).maxByteLength; });
note("target", function () { return new ArrayBuffer(1, new Proxy({ maxByteLength: 6 }, {})).maxByteLength; });
`));

  // node 25 refuses these methods on a resizable buffer, so the values are the specification's: SetUint8ArrayBytes
  // writes at most TypedArrayLength bytes, and setFromHex answers the characters read and the bytes written
  // (§23.3.10, §23.3.6 step 5), here 0 and 0 for a view without room.
  it("bounds a Uint8Array's text methods by the length its buffer has now", async () => {
    const source = `
var b = new ArrayBuffer(2, { maxByteLength: 6 }), v = new Uint8Array(b);
function same(a, e) { if (a !== e) throw a + " is not " + e; }
var r = v.setFromHex("01020304"); same(r.read + "," + r.written, "4,2");
same(v.toHex(), "0102"); same(v.toBase64(), "AQI=");
b.resize(6); same(v.join(), "1,2,0,0,0,0"); same(v.toHex(), "010200000000");
b.resize(3); r = v.setFromBase64("BQYHCAkK"); same(r.read + "," + r.written, "4,3"); same(v.toBase64(), "BQYH");
b.resize(6); same(v.join(), "5,6,7,0,0,0");
b.resize(0); r = v.setFromHex("0102"); same(r.read + "," + r.written, "0,0"); same(v.toHex(), "");
var f = new Uint8Array(b, 0, 0), name = ""; b.resize(4); f = new Uint8Array(b, 0, 3); b.resize(2);
try { f.toHex(); } catch (e) { name = e.name; } same(name, "TypeError");`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });

  // Each reaches \`subarray\`, which asks whether its receiver follows a resizable buffer.
  it.each([
    ["in a comment", `// maxByteLength`],
    ["as an own property", `var o = { maxByteLength: 1 }; if (o.maxByteLength !== 1) throw 1;`],
    ["as a getter's read", `if (u.buffer.maxByteLength !== 4) throw 1;`],
    ["in a function no one calls", `function unused() { return new ArrayBuffer(1, { maxByteLength: 2 }); }`],
    [
      "beside a SharedArrayBuffer",
      `function shared(o) { return new SharedArrayBuffer(3, o); } if (shared().byteLength !== 3) throw 1;
function growable() { return shared({ maxByteLength: 4 }); }`,
    ],
    ["in a string", `if (JSON.parse('{"maxByteLength":2}').maxByteLength !== 2) throw 1;`],
  ])("runs a program without a resizable buffer that names the option %s", async (_which, named) => {
    const source = `var u = new Uint8Array(4); ${named}
if (u.subarray(1).length !== 3) throw 2;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });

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
