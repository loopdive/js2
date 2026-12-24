// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9116) for-in over a proxy, and over an object with a proxy on its prototype chain, with the engines' order of traps.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const TRACED = `
var out = [], log = [];
function t(f) { log = []; try { out.push(f() + " " + log); } catch (e) { out.push(e.name + " " + log); } }
function keys(o) { var r = ""; for (var k in o) r += k; return r; }
function traced(o) {
  return new Proxy(o, {
    ownKeys: function (t) { log.push("keys"); return Reflect.ownKeys(t); },
    getPrototypeOf: function (t) { log.push("prototype"); return Reflect.getPrototypeOf(t); },
    getOwnPropertyDescriptor: function (t, k) { log.push("own " + k); return Reflect.getOwnPropertyDescriptor(t, k); },
    has: function (t, k) { log.push("has " + k); return k in t; },
  });
}
`;
const CHAINS = `
t(function () { return keys(traced({ a: 1, b: 2 })); });
t(function () { return keys(Object.create(traced({ a: 1, b: 2 }))); });
t(function () { var o = Object.create(traced({ a: 1, b: 2 })); o.b = 3; o.c = 1; return keys(o); });
t(function () { return keys(traced(traced({ a: 1 }))); });
t(function () { return keys(Object.create(Object.create(traced({ a: 1 })))); });
t(function () { return keys(traced([7, 8])); });
t(function () { return keys({ m: 1 }) + keys([4, 5]) + keys(null) + keys(undefined); });
t(function () { function f() {} f.q = 1; return keys(new Proxy(f, {})); });
`;
const VISITS = `
t(function () { return keys(traced(Object.create({ h: 1 }, { h: { value: 1, enumerable: false }, v: { value: 1, enumerable: true } }))); });
t(function () { var o = { z: 1 }; o[Symbol("q")] = 1; return keys(traced(o)); });
t(function () { var o = { a: 1, b: 2, c: 3 }, r = ""; for (var k in traced(o)) { r += k; delete o.b; } return r; });
t(function () { var r = ""; for (var k in traced({ a: 1, b: 2, c: 3 })) { if (k === "a") continue; r += k; break; } return r; });
t(function () { return keys(new Proxy({ a: 1 }, { ownKeys: function () { return ["b", "1", "a"]; } })); });
t(function () { return keys(new Proxy({}, { ownKeys: function () { throw new RangeError(); } })); });
t(function () { return keys(new Proxy({ a: 1 }, { getOwnPropertyDescriptor: function () { throw new RangeError(); } })); });
t(function () { var r = Proxy.revocable({ a: 1 }, {}); r.revoke(); return keys(r.proxy); });
`;
it.each([
  ["the keys of the whole chain are listed first", CHAINS],
  ["each key is looked up right before its visit", VISITS],
])(
  "%s",
  async (_, rows) => {
    await agreesWithNode(`${TRACED}${rows}out = out.join("|");`, true, runnerOptions());
  },
  120_000,
);
