// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8571) ArrayBuffer.prototype's `transfer`, `transferToFixedLength`, `detached`, `maxByteLength` and `resizable`
// (§25.1.6) on the Prepared path, for the fixed-length buffers it makes, each against node.
import { afterEach, describe, expect, it } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
function filled(length) {
  var b = new ArrayBuffer(length), v = new Uint8Array(b);
  for (var i = 0; i < length; i++) v[i] = i + 1;
  return b;
}
function bytes(b) {
  var v = new Uint8Array(b), s = "";
  for (var i = 0; i < v.length; i++) s += v[i] + ",";
  return b.byteLength + ":" + s;
}
`;
const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#8571 ArrayBuffer transfer on the Prepared path", { timeout: SLOW }, () => {
  it("moves the bytes to a new buffer and detaches the old one", () =>
    agrees(`
note("same", function () { var b = filled(4), t = b.transfer(); return bytes(t) + (t === b) + b.byteLength + b.detached; });
note("undefined", function () { return bytes(filled(3).transfer(undefined)); });
note("larger", function () { return bytes(filled(3).transfer(6)); });
note("smaller", function () { return bytes(filled(6).transfer(2)); });
note("zero", function () { return bytes(filled(3).transfer(0)); });
note("from zero", function () { return bytes(filled(0).transfer(2)); });
note("text", function () { return bytes(filled(3).transfer("2.9")); });
note("null", function () { return bytes(filled(3).transfer(null)); });
note("fixed", function () { var t = filled(3).transferToFixedLength(4); return bytes(t) + t.resizable; });
note("fixed same", function () { return bytes(filled(3).transferToFixedLength()); });
note("negative", function () { return filled(3).transfer(-1); });
note("huge", function () { return filled(3).transfer(7 * 1125899906842624); });
note("kept after a failure", function () {
  var b = filled(2);
  try { b.transfer(-1); } catch (e) {}
  try { b.transfer(7 * 1125899906842624); } catch (e) {}
  return bytes(b) + b.detached;
});
note("twice", function () { var b = filled(2); b.transfer(); return b.transfer(); });
note("coerced first", function () {
  var b = filled(2), log = "";
  b.transfer();
  try { b.transfer({ valueOf: function () { log += "v"; return 1; } }); } catch (e) { log += e.name; }
  return log;
});
note("detached while coerced", function () {
  var b = filled(2);
  return b.transfer({ valueOf: function () { b.transfer(); return 1; } });
});
note("no species", function () {
  var b = filled(2), called = 0;
  b.constructor = function () { called++; };
  var t = b.transfer();
  return called + ":" + (Object.getPrototypeOf(t) === ArrayBuffer.prototype) + t.constructor.name;
});
note("views", function () {
  var b = filled(4), old = new Uint8Array(b), view = new DataView(b), t = b.transfer(), fresh = new Uint8Array(t);
  fresh[0] = 9;
  var log = [old.length, old[0], fresh[0], old.byteLength].join();
  try { view.getInt8(0); } catch (e) { log += e.name; }
  return log;
});
note("value", function () {
  var f = ArrayBuffer.prototype.transfer;
  return [f.name, f.length, bytes(f.call(filled(2), 3))].join("|");
});
note("fixed value", function () {
  var f = ArrayBuffer.prototype.transferToFixedLength;
  return [f.name, f.length, bytes(f.call(filled(2), 1))].join("|");
});
note("receiver", function () { return ArrayBuffer.prototype.transfer.call({}); });
note("view receiver", function () { return ArrayBuffer.prototype.transfer.call(new Uint8Array(1)); });
note("shared receiver", function () { return ArrayBuffer.prototype.transfer.call(new SharedArrayBuffer(1)); });
note("nothing", function () { return ArrayBuffer.prototype.transferToFixedLength.call(undefined); });
`));

  it("reads a buffer's state", () =>
    agrees(`
function getter(name) { return Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, name).get; }
["detached", "maxByteLength", "resizable"].forEach(function (name) {
  note(name, function () {
    var b = filled(3), before = b[name];
    b.transfer();
    return before + "," + b[name];
  });
  note(name + " property", function () {
    var d = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, name);
    return [d.get.name, d.get.length, d.set, d.enumerable, d.configurable].join();
  });
  note(name + " called", function () { return getter(name).call(filled(2)); });
  note(name + " of the prototype", function () { return ArrayBuffer.prototype[name]; });
  note(name + " of an object", function () { return getter(name).call({}); });
  note(name + " of a view", function () { return getter(name).call(new DataView(filled(1))); });
  note(name + " of a shared buffer", function () { return getter(name).call(new SharedArrayBuffer(1)); });
  note(name + " in", function () { return name in filled(1); });
});
note("typeof", function () { return typeof filled(1).detached + typeof filled(1).resizable; });
note("write", function () { "use strict"; filled(1).detached = 1; });
note("ordinary", function () {
  var o = { transfer: 1, detached: 2 };
  return [o.transfer, o.detached, {}.transfer, {}.resizable].join();
});
`));

  it("answers a constant read of each member", () =>
    agrees(`
note("detached", function () { var b = filled(3), a = b.detached; b.transfer(); return a + "," + b.detached; });
note("maxByteLength", function () { var b = filled(3), a = b.maxByteLength; b.transfer(); return a + "," + b.maxByteLength; });
note("resizable", function () { return filled(3).resizable; });
`));

  // The programs neither create an ArrayBuffer nor print, which each hold ArrayBuffer.prototype by themselves.
  it.each([
    [
      "a TypedArray",
      `var b = new Uint8Array(2).buffer, { resizable } = b;
if (b.detached || resizable || b.maxByteLength !== 2 || !("detached" in b)) throw 1;
b.transfer();
if (!b.detached) throw 2;`,
    ],
    ["fromHex", `if (Uint8Array.fromHex("0a").buffer.resizable !== false) throw 1;`],
    ["a DataView", `if (new DataView(new Uint8Array(3).buffer).buffer.detached !== false) throw 1;`],
    ["a TypedArray, by Reflect.get", `if (Reflect.get(new Uint8Array(2).buffer, "resizable") !== false) throw 1;`],
    [
      "a TypedArray, by a computed key",
      `function read(o, k) { return o[k]; }
if (read(new Uint8Array(2), "buf" + "fer").detached !== false) throw 1;`,
    ],
  ])("answers the members of the buffer of %s where the program makes none itself", async (_whose, source) => {
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });

  it("copyWithin throws for a buffer detached while its arguments convert only where an element is left to copy", () =>
    agrees(`
function moved(length, at, to) {
  var u = new Uint8Array(length), b = u.buffer, args = [0, 0, length];
  args[at] = { valueOf: function () { b.transfer(); return to; } };
  return u.copyWithin(args[0], args[1], args[2]) === u;
}
note("target at the end", function () { return moved(4, 0, 4); });
note("start at the end", function () { return moved(4, 1, 4); });
note("end at the start", function () { return moved(4, 2, 0); });
note("empty", function () { return moved(0, 1, 0); });
note("target", function () { return moved(4, 0, 1); });
note("start", function () { return moved(4, 1, 1); });
note("end", function () { return moved(4, 2, 3); });
note("not detached", function () { return new Uint8Array([1, 2, 3, 4]).copyWithin(1, 0) + "|" + new Uint8Array([1, 2]).copyWithin(0, 1, 0); });
`));
});
