// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8938) The Atomics functions on the elements of a BigInt array (§25.4) on the Prepared path, each against node.
import { afterEach, describe, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
var signed = new BigInt64Array(2), unsigned = new BigUint64Array(new SharedArrayBuffer(16));
`;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#8938 Atomics on BigInt arrays on the Prepared path", { timeout: 300_000 }, () => {
  it("combines the old value and the operand modulo 2^64", () =>
    agrees(`
["add", "sub", "and", "or", "xor", "exchange"].forEach(function (name) {
  [signed, unsigned].forEach(function (array) {
    [[5n, 3n], [-1n, 1n], [2n ** 63n - 1n, 2n], [0n, 2n ** 64n + 7n], [0n, -(2n ** 65n) - 1n]].forEach(function (pair) {
      array[1] = pair[0];
      note(name, function () { return [Atomics[name](array, 1, pair[1]), array[1], array[0]].join(); });
    });
  });
});
note("a Boolean", function () { return Atomics.add(signed, 0, true) + "," + signed[0]; });
note("a String", function () { return Atomics.add(signed, 0, "12") + "," + signed[0]; });
note("a Number", function () { return Atomics.add(signed, 0, 1); });
note("nothing", function () { return Atomics.add(signed, 0); });
note("a BigInt for a Number element", function () { return Atomics.add(new Int32Array(1), 0, 1n); });
`));

  it("compares the bits of the element", () =>
    agrees(`
function swap(array, held, expected) {
  array[0] = held;
  note("swap", function () { return [Atomics.compareExchange(array, 0, expected, 9n), array[0]].join(); });
}
swap(signed, 5n, 5n); swap(signed, 5n, 4n); swap(signed, -1n, 2n ** 64n - 1n); swap(signed, 1n, 2n ** 64n + 1n);
swap(unsigned, 2n ** 64n - 1n, -1n); swap(unsigned, 2n ** 63n, -(2n ** 63n)); swap(unsigned, 1n, 2n ** 32n + 1n);
`));

  it("loads, stores, notifies and does not wait for another value", () =>
    agrees(`
note("store", function () { return [Atomics.store(signed, 1, 2n ** 64n + 3n), Atomics.load(signed, 1)].join(); });
note("load", function () { unsigned[0] = -2n; return Atomics.load(unsigned, 0); });
note("notify", function () { return Atomics.notify(signed, 0, 1); });
note("notify unsigned", function () { return Atomics.notify(unsigned, 0, 1); });
note("index", function () { return Atomics.load(signed, 2); });
var shared = new BigInt64Array(new SharedArrayBuffer(8));
note("not equal", function () { return Atomics.wait(shared, 0, 42n, 0); });
note("timed out", function () { return Atomics.wait(shared, 0, 0n, 0); });
note("wait unshared", function () { return Atomics.wait(signed, 0, 0n, 0); });
note("wait unsigned", function () { return Atomics.wait(unsigned, 0, 0n, 0); });
note("wait for a Number", function () { return Atomics.wait(shared, 0, 0, 0); });
`));

  it("converts the operands before it reads, and tests the bounds after", () =>
    agrees(`
note("order", function () {
  var log = "", array = new BigInt64Array(1);
  function value(name, answer) { return { valueOf: function () { log += name; array[0] = 7n; return answer; } }; }
  return [Atomics.compareExchange(array, value("i", 0), value("e", 7n), value("r", 2n)), array[0], log].join();
});
`));
});
