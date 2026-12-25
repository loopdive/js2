// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9198 — %TypedArray%.prototype's toReversed, toSorted and with on the Prepared path, and the default order of BigInts.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const PRELUDE = `
  var out = [];
  function show(a) { out.push(Object.prototype.toString.call(a) + a.length + ":" + a.join()); }
  function failure(f) { try { f(); out.push("no error"); } catch (e) { out.push(e.name || String(e)); } }
`;
const agrees = (source: string) => agreesWithNode(`${PRELUDE}${source}\nout = out.join(" ");`, true, runnerOptions());

it("each method answers a new TypedArray of the receiver's type, whatever its constructor, and leaves the receiver", async () => {
  await agrees(`
    var a = new Int16Array([3, 1, 2]);
    a.constructor = Uint8Array;
    show(a.toReversed()); show(a.toSorted()); show(a.with(1, 70000)); show(a);
    out.push(a.toReversed() === a, a.toSorted() === a, a.with(0, 3) === a);
    var empty = new Float32Array(0);
    show(empty.toReversed()); show(empty.toSorted()); show(new Uint8Array([5]).toReversed());
    failure(function () { Int8Array.prototype.with.call([1], 0, 1); });
    failure(function () { Int8Array.prototype.toReversed.call([1]); });
    failure(function () { Int8Array.prototype.toSorted.call([1]); });
  `);
}, 600_000);

it("with converts index and value first, then tests the index against the length the receiver has by then", async () => {
  await agrees(`
    var a = new Uint8Array([1, 2, 3]), log = [];
    function logged(name, value) { return { valueOf: function () { log.push(name); return value; } }; }
    show(a.with(logged("index", -1), logged("value", 300))); show(a.with(-0.5, 9)); show(a.with("1", "7")); show(a.with(0));
    failure(function () { a.with(logged("far index", 3), logged("its value", 1)); });
    failure(function () { a.with(-4, 1); });
    failure(function () { a.with(Infinity, 1); });
    failure(function () { a.with(9, { valueOf: function () { throw "value first"; } }); });
    var buffer = new ArrayBuffer(4, { maxByteLength: 8 }), tracking = new Uint8Array(buffer);
    failure(function () { tracking.with(3, { valueOf: function () { buffer.resize(2); return 1; } }); });
    out.push(log.join());
  `);
}, 600_000);

it("toSorted orders as sort does, by a comparefn or numerically", async () => {
  await agrees(`
    var f = new Float64Array([3, NaN, -0, 0, -Infinity, 100, 20]);
    var sorted = f.toSorted();
    show(sorted); out.push(1 / sorted[1], 1 / sorted[2]);
    show(f.toSorted(undefined)); show(new Int8Array([1, 3, 2]).toSorted(function (x, y) { return y - x; })); show(f);
    failure(function () { f.toSorted(null); });
    failure(function () { f.toSorted(function () { throw "compared"; }); });
  `);
}, 600_000);

it("BigInts sort by value without a comparefn, and with takes only a BigInt", async () => {
  await agrees(`
    var a = new BigInt64Array([3n, -1n, 9007199254740993n, 9007199254740992n, 0n]);
    show(a.toSorted()); show(a.toReversed()); show(a.with(0, 7n)); show(a);
    out.push(a.sort() === a); show(a);
    show(new BigUint64Array([2n, 18446744073709551615n, 1n]).sort());
    failure(function () { a.with(0, 1); });
  `);
}, 600_000);
