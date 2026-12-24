// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8929) A growable SharedArrayBuffer (the `maxByteLength` option and `grow`, §25.2) on the Prepared path, and the
// views that follow its length, each against node.
import { afterEach, describe, expect, it } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
function make(n, m) { return new SharedArrayBuffer(n, { maxByteLength: m }); }
`;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#8929 growable SharedArrayBuffers on the Prepared path", { timeout: 300_000 }, () => {
  it("makes a growable buffer, grows it and refuses the other ones", () =>
    agrees(`
note("state", function () { var b = make(4, 8); return [b.byteLength, b.maxByteLength, b.growable].join(); });
note("fixed state", function () { var b = new SharedArrayBuffer(4); return [b.maxByteLength, b.growable].join(); });
note("grow", function () { var b = make(1, 3), r = b.grow(3); return [r, b.byteLength].join(); });
note("same size", function () { var b = make(2, 3); b.grow(2); return b.byteLength; });
note("too far", function () { return make(1, 2).grow(3); });
note("smaller", function () { return make(2, 3).grow(1); });
note("fixed first", function () { var l = ""; try { new SharedArrayBuffer(1).grow({ valueOf: function () { l += "v"; } }); } catch (e) { l += e.name; } return l; });
note("over max", function () { return make(3, 2); });
note("order", function () { var l = ""; new SharedArrayBuffer({ valueOf: function () { l += "a"; return 1; } }, { get maxByteLength() { l += "b"; return { valueOf: function () { l += "c"; return 2; } }; } }); return l; });
note("undefined max", function () { return new SharedArrayBuffer(1, { maxByteLength: undefined }).growable; });
note("grow value", function () { var f = SharedArrayBuffer.prototype.grow; return f.name + f.length; });
note("slice", function () { var b = make(3, 8), s = b.slice(1); return [s.byteLength, s.growable].join(); });
class S extends SharedArrayBuffer {}
note("subclass", function () { var b = new S(1, { maxByteLength: 4 }); b.grow(4); return [b.byteLength, b instanceof S].join(); });
`));

  it("keeps the two buffers apart", () =>
    agrees(`
var shared = make(1, 2), plain = new ArrayBuffer(1, { maxByteLength: 2 });
var get = function (C, k) { return Object.getOwnPropertyDescriptor(C.prototype, k).get; };
note("grow of plain", function () { return SharedArrayBuffer.prototype.grow.call(plain, 2); });
note("resize of shared", function () { return ArrayBuffer.prototype.resize.call(shared, 2); });
note("growable of plain", function () { return get(SharedArrayBuffer, "growable").call(plain); });
note("maximum of plain", function () { return get(SharedArrayBuffer, "maxByteLength").call(plain); });
note("maximum of shared", function () { return get(ArrayBuffer, "maxByteLength").call(shared); });
note("maximum", function () { return get(SharedArrayBuffer, "maxByteLength").call(shared) + get(ArrayBuffer, "maxByteLength").call(plain); });
note("names", function () { return [get(SharedArrayBuffer, "growable").name, "resizable" in shared, "growable" in plain].join(); });
`));

  it("lets a view follow the length", () =>
    agrees(`
note("views", function () {
  var b = make(4, 8), v = new Uint8Array(b), f = new Uint8Array(b, 1, 2), d = new DataView(b, 2), s = "";
  for (var i = 0; i < 4; i++) v[i] = i + 1;
  function state() { s += [v.length, v.join(""), f.length, d.byteLength].join() + "/"; }
  state(); b.grow(6); state(); v[5] = 9; b.grow(8); state();
  return s;
});
note("prevent extensions", function () { return Object.isExtensible(Object.preventExtensions(new Uint8Array(make(2, 4), 0, 2))); });
note("atomics", function () { var b = make(4, 8), v = new Int32Array(b); b.grow(8); Atomics.store(v, 1, 5); return Atomics.add(v, 1, 2) + v[1]; });
`));

  // node prevents extensions of either view; §10.4.5.2 step 1 answers false for one that follows its buffer.
  it("refuses preventExtensions of a view that follows its buffer", async () => {
    const source = `var b = new SharedArrayBuffer(2, { maxByteLength: 4 });
if (Reflect.preventExtensions(new Uint8Array(b))) throw 1;
if (!Reflect.preventExtensions(new Uint8Array(b, 0, 2))) throw 2;
if (Reflect.preventExtensions(new Uint8Array(new ArrayBuffer(2, { maxByteLength: 4 }), 0, 2))) throw 3;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });
});
