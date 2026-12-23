// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8540) The Atomics functions (§25.4) on the Prepared path, each against node: every function on every integer element
// type, the order of the conversions, the errors, and `wait` and `notify` in a program of one agent.
import { afterEach, describe, expect, it } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
`;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#8540 Atomics on the Prepared path", { timeout: SLOW }, () => {
  it("reads, modifies and writes every integer element type", () =>
    agrees(`
var types = [Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array, Uint32Array];
var operands = [1, -1, 200, -40000, 4294967295, 1e20, 3.9, -3.9, NaN, Infinity, undefined, "7", 2147483648];
for (var t = 0; t < types.length; t++) {
  var view = new types[t](new SharedArrayBuffer(16));
  for (var i = 0; i < operands.length; i++) {
    var v = operands[i];
    view[1] = -5;
    out += [
      Atomics.add(view, 1, v), Atomics.load(view, 1), Atomics.sub(view, 1, 77), Atomics.sub(view, 1, v), view[1],
      Atomics.and(view, 1, v), Atomics.or(view, 1, 90), Atomics.or(view, 1, v), Atomics.xor(view, 1, v), view[1],
      Atomics.exchange(view, 1, v), Atomics.exchange(view, 1, 3), Atomics.store(view, 1, v), view[1],
      Atomics.compareExchange(view, 1, v, 11), view[1], Atomics.compareExchange(view, 1, 12, 13), view[1], view[0],
    ].join() + ";";
  }
}
`));

  it("compares only the bits of the element's width", () =>
    agrees(`
var bytes = new Uint8Array(4), signed = new Int8Array(4), half = new Int16Array(2), word = new Uint32Array(1);
bytes[0] = 255; signed[0] = -1; half[0] = -1; word[0] = 4294967295;
note("byte", function () { return [Atomics.compareExchange(bytes, 0, -1, 256 + 9), bytes[0]].join(); });
note("signed", function () { return [Atomics.compareExchange(signed, 0, 255, 128), signed[0]].join(); });
note("half", function () { return [Atomics.compareExchange(half, 0, 65535, 32768), half[0]].join(); });
note("word", function () { return [Atomics.compareExchange(word, 0, -1, -2), word[0]].join(); });
note("other", function () { return [Atomics.compareExchange(half, 0, 0, 5), half[0]].join(); });
note("zero", function () { return 1 / Atomics.store(signed, 1, -0); });
note("fraction", function () { return Atomics.store(signed, 1, 300.7); });
`));

  it("orders its checks and conversions", () =>
    agrees(`
var log = "";
var says = function (name, value) { return { valueOf: function () { log += name; return value; } }; };
var view = new Int32Array(new SharedArrayBuffer(8));
var names = ["add", "and", "or", "sub", "xor", "exchange", "store", "load", "compareExchange", "notify", "wait"];
var bad = [undefined, 1, "x", {}, [], new ArrayBuffer(8), new DataView(new ArrayBuffer(8)), new Float64Array(2),
  new Float32Array(2), new Uint8ClampedArray(2)];
names.forEach(function (name) {
  bad.forEach(function (value, i) { note(name + i, function () { return Atomics[name](value, says("i", 0), says("v", 0)); }); });
  [2, -1, Infinity, says("j", 2)].forEach(function (index, i) {
    note(name + "@" + i, function () { return Atomics[name](view, index, says("v", 0), says("w", 0)); });
  });
  note(name + " index", function () { return Atomics[name](view, says("k", "1"), says("l", 1), says("m", 0)); });
  note(name + " symbol", function () { return Atomics[name](view, Symbol(), 0); });
  note(name + " new", function () { return new Atomics[name](view, 0, 0); });
});
note("int16 notify", function () { return Atomics.notify(new Int16Array(2), 0, 0); });
note("int16 wait", function () { return Atomics.wait(new Int16Array(new SharedArrayBuffer(4)), 0, 0, 0); });
note("unshared wait", function () { return Atomics.wait(new Int32Array(2), says("n", 0), 0, 0); });
out += log;
`));

  it("waits and notifies as the only agent", () =>
    agrees(`
var view = new Int32Array(new SharedArrayBuffer(8));
view[1] = 42;
note("differs", function () { return Atomics.wait(view, 1, 41, 1000); });
note("differs forever", function () { return Atomics.wait(view, 1, 41); });
note("no time", function () { return Atomics.wait(view, 1, 42, 0); });
note("past", function () { return Atomics.wait(view, 1, 42, -5); });
note("some time", function () { return Atomics.wait(view, 1, 42, 2); });
note("wrapped", function () { return Atomics.wait(view, 1, 42 + 4294967296, null); });
note("nobody", function () { return Atomics.notify(view, 1); });
note("count", function () { return Atomics.notify(view, 1, -3); });
note("unshared", function () { return Atomics.notify(new Int32Array(1), 0, 1); });
note("poisoned", function () { return Atomics.notify(view, 1, { valueOf: function () { throw new RangeError(); } }); });
`));

  it("aborts a wait nothing ends", async () => {
    const forever = "var view = new Int32Array(new SharedArrayBuffer(4)); Atomics.wait(view, 0, 0);";
    await expect(runPrepared(forever, runnerOptions())).rejects.toThrow(/RuntimeError/);
  });

  // node answers `false` for a fraction whose integer part is lock-free; ToIntegerOrInfinity comes first.
  it("truncates the size isLockFree is asked for", async () => {
    expect(await runPrepared("if (!Atomics.isLockFree(4.9)) throw 1;", runnerOptions())).toBe("returned");
  });

  it("is an ordinary object of functions", () =>
    agrees(`
note("tag", function () { return Object.prototype.toString.call(Atomics) + typeof Atomics; });
note("proto", function () { return Object.getPrototypeOf(Atomics) === Object.prototype; });
note("add", function () { return Atomics.add.name + Atomics.add.length + Atomics.compareExchange.length; });
note("call", function () { return Atomics(); });
note("lock free", function () {
  return [1, 2, 3, 4, 5, 8, 9, "4", 3.9, NaN, undefined, 0].map(function (n) { return Atomics.isLockFree(n); }).join();
});
note("descriptor", function () {
  var d = Object.getOwnPropertyDescriptor(Atomics, "xor");
  return [d.writable, d.enumerable, d.configurable, d.value === Atomics.xor].join();
});
note("detached call", function () { var add = Atomics.add, v = new Int8Array(1); return add(v, 0, 5) + "" + v[0]; });
`));
});
