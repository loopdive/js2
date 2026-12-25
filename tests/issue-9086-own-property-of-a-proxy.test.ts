// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9086 — `Object.hasOwn`, `hasOwnProperty` and `propertyIsEnumerable` of a proxy: its [[GetOwnProperty]], trap included.
// Each program computes `out` and is checked against node, with a wrong answer that must throw.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

const PRELUDE = `var out = "", log = function () { out += Array.prototype.map.call(arguments, String).join(" ") + "\\n"; };
var own = Object.prototype.hasOwnProperty, listed = Object.prototype.propertyIsEnumerable;
function ask(o, k) { return [Object.hasOwn(o, k), own.call(o, k), o.hasOwnProperty(k), listed.call(o, k)].join(); }
function t(f) { try { return String(f()); } catch (e) { return "!" + e.name; } }
`;

const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions(), freshRealmOut);

describe("#9086 — own properties of a proxy", () => {
  it("asks the trap once, and the target where there is none", { timeout: SLOW }, () =>
    agrees(`var asked = [], s = Symbol("s"), target = { a: 1, gone: 2, [s]: 3 };
Object.defineProperty(target, "hidden", { value: 4, configurable: true });
var handler = { getOwnPropertyDescriptor: function (o, k) {
  asked.push(String(k)); return k === "gone" ? undefined : Reflect.getOwnPropertyDescriptor(o, k);
} };
[new Proxy(target, handler), new Proxy(target, {}), new Proxy(new Proxy(target, handler), {})].forEach(function (p) {
  log(ask(p, "a"), ask(p, "gone"), ask(p, "hidden"), ask(p, s), ask(p, "none"), ask(p, "toString"));
});
log(asked.length, asked.slice(0, 5));
var key = { toString: function () { asked.push("convert"); return "a"; } }, first = new Proxy(target, handler);
asked = []; log(Object.hasOwn(first, key), own.call(first, key), listed.call(first, key), asked);
asked = []; log(t(function () { return Object.hasOwn(null, key); }), t(function () { return own.call(null, key); }), asked);`),
  );

  it("of functions and arrays, and throws for a revoked one", { timeout: SLOW }, () =>
    agrees(`var f = new Proxy(function (a, b) {}, { __proto__: null }), list = new Proxy([1], {});
log(ask(list, 0), ask(list, 1), ask(list, "length"), Object.hasOwn(f, "length"), own.call(f, "x"));
var gone = Proxy.revocable({}, {}); gone.revoke();
log(t(function () { return Object.hasOwn(gone.proxy, "a"); }), t(function () { return own.call(gone.proxy, "a"); }));
log(t(function () { return Object.hasOwn(null, "a"); }), ask({ a: 1 }, "a"), Object.hasOwn("ab", "1"), own.call("ab", "length"));`),
  );
});
