// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8578) A Proxy where only its identity counts (a collection's key) or only internal slots do (a built-in method's
// receiver), on the Prepared path, each against node. The handler counts every trap: none may run.
import { afterEach, describe, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
const PRELUDE = `
var out = "", traps = 0;
var handler = new Proxy({}, { get: function () { traps++; return undefined; } });
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
`;
const agrees = (body: string) => agreesWithNode(`${PRELUDE}${body}\nout += traps;`, true, runnerOptions());

describe("#8578 a Proxy as identity and as a receiver", { timeout: SLOW }, () => {
  it("is a key of its own in every collection", () =>
    agrees(`
var target = {}, fn = function () {};
var keys = [new Proxy(target, handler), new Proxy(target, handler), new Proxy(fn, handler), target, fn, {}];
[["Map", new Map()], ["WeakMap", new WeakMap()]].forEach(function (row) {
  var map = row[1];
  note(row[0], function () {
    var seen = [];
    keys.forEach(function (key, i) { seen.push(map.has(key), map.get(key), map.delete(key), map.set(key, i) === map); });
    keys.forEach(function (key) { seen.push(map.get(key)); });
    seen.push(map.delete(keys[0]), map.delete(keys[0]));
    keys.forEach(function (key) { seen.push(map.has(key)); });
    return seen.join();
  });
});
[["Set", new Set([keys[0], keys[2]])], ["WeakSet", new WeakSet([keys[0], keys[2]])]].forEach(function (row) {
  var set = row[1];
  note(row[0], function () {
    var seen = keys.map(function (key) { return set.has(key); });
    seen.push(set.add(keys[1]) === set, set.delete(keys[0]));
    return seen.concat(keys.map(function (key) { return set.has(key); })).join();
  });
});
note("entries", function () { return new Map([[keys[0], keys[1]]]).get(keys[0]) === keys[1]; });
note("forEach", function () {
  var same = 0;
  new Set(keys).forEach(function (key, i) { if (keys.indexOf(key) >= 0) same++; });
  return same;
});
`));

  it("has no internal slot of its target", () =>
    agrees(`
note("Map get", function () { return new Proxy(new Map(), {}).get(1); });
note("Map size", function () { return new Proxy(new Map(), {}).size; });
note("Map keys", function () { return Map.prototype.keys.call(new Proxy(new Map(), handler)); });
note("WeakSet add", function () { return WeakSet.prototype.add.call(new Proxy(new WeakSet(), handler), {}); });
note("Date", function () { return Date.prototype.getTime.call(new Proxy(new Date(0), handler)); });
note("setTime", function () {
  return Date.prototype.setTime.call(new Proxy(new Date(0), handler), { valueOf: function () { traps++; return 1; } });
});
note("ArrayBuffer", function () { return ArrayBuffer.prototype.slice.call(new Proxy(new ArrayBuffer(2), handler)); });
note("DataView of", function () { return new DataView(new Proxy(new ArrayBuffer(2), handler)); });
note("DataView", function () {
  return DataView.prototype.getInt8.call(new Proxy(new DataView(new ArrayBuffer(2)), handler), 0);
});
note("fill", function () { return new Proxy(new Uint8Array(2), {}).fill(0); });
note("Symbol", function () { return Symbol.prototype.toString.call(new Proxy({}, handler)); });
note("BigInt", function () { return BigInt.prototype.valueOf.call(new Proxy({}, handler)); });
note("iterator", function () { return new Proxy([1].values(), {}).next(); });
note("own", function () { return new Date(5).getTime() + new Map([[1, 2]]).get(1); });
`));
});
