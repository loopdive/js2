// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8158 — on the Prepared path a proxy answers the internal methods the `Object` statics and Reflect run on it:
// [[GetPrototypeOf]], [[IsExtensible]], [[PreventExtensions]] and [[GetOwnProperty]] (§10.5.1, §10.5.3-10.5.5), each
// with its invariant checks; and every internal method forwards through a chain of proxies whose traps are undefined.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

const CHECK = `var parts = [];
function check(f) { try { parts.push(f()); } catch (e) { parts.push(e.constructor === TypeError ? "TypeError" : "other"); } }`;

it(
  "the getPrototypeOf, isExtensible and preventExtensions traps: arguments, answers and invariants",
  async () =>
    agreesWithNode(
      `${CHECK}
var log = [], proto = { tag: 1 }, target = {}, handler = {
  getPrototypeOf: function (t) { log.push("gpo " + (t === target) + " " + (this === handler)); return proto; },
  isExtensible: function (t) { log.push("ie " + (t === target)); return 1; },
  preventExtensions: function (t) { log.push("pe"); return 0; }
};
var p = new Proxy(target, handler);
check(function () { return Object.getPrototypeOf(p) === proto; });
check(function () { return Reflect.getPrototypeOf(p) === proto; });
check(function () { return Object.isExtensible(p); });
check(function () { return Reflect.isExtensible(p); });
check(function () { return Reflect.preventExtensions(p); });
check(function () { return Object.preventExtensions(p); });
check(function () { return Object.getPrototypeOf(new Proxy({}, { getPrototypeOf: function () { return 1; } })); });
check(function () { return Object.getPrototypeOf(new Proxy({}, { getPrototypeOf: function () { return null; } })); });
var locked = Object.preventExtensions({});
check(function () { return Object.getPrototypeOf(new Proxy(locked, { getPrototypeOf: function () { return proto; } })); });
check(function () { return Object.getPrototypeOf(new Proxy(locked, { getPrototypeOf: function () { return Object.prototype; } })) === Object.prototype; });
check(function () { return Object.isExtensible(new Proxy(locked, { isExtensible: function () { return true; } })); });
check(function () { return Object.isExtensible(new Proxy(locked, { isExtensible: function () { return false; } })); });
check(function () { return Reflect.preventExtensions(new Proxy({}, { preventExtensions: function () { return true; } })); });
check(function () { return Reflect.preventExtensions(new Proxy(locked, { preventExtensions: function () { return true; } })); });
check(function () { return Object.isExtensible(new Proxy({}, { isExtensible: 1 })); });
var open = {}, forwarding = new Proxy(open, {});
check(function () { return Object.isExtensible(forwarding); });
check(function () { return Reflect.preventExtensions(forwarding); });
check(function () { return Object.isExtensible(open); });
var out = parts.join("|") + "#" + log.join(",");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "the getOwnPropertyDescriptor trap: the completed descriptor and the invariants",
  async () =>
    agreesWithNode(
      `${CHECK}
function show(d) { return d === undefined ? "none" : [d.value, d.writable, d.enumerable, d.configurable, typeof d.get].join(","); }
var target = { a: 1 };
Object.defineProperty(target, "fixed", { value: 2 });
Object.defineProperty(target, "slot", { value: 3, writable: true });
var answers = {
  a: { value: 5, configurable: true },
  fixed: { value: 2, writable: false, enumerable: false, configurable: false },
  wrong: { value: 9, configurable: true },
  slot: { value: 3, writable: false, configurable: false },
  made: { value: 1, configurable: false },
  acc: { get: function () { return 1; }, enumerable: true, configurable: true },
  loose: { value: 3, configurable: false }
};
var log = [];
var p = new Proxy(target, { getOwnPropertyDescriptor: function (t, k) { log.push(k + " " + (t === target)); return answers[k]; } });
check(function () { return show(Object.getOwnPropertyDescriptor(p, "a")); });
check(function () { return show(Reflect.getOwnPropertyDescriptor(p, "fixed")); });
check(function () { return show(Object.getOwnPropertyDescriptor(p, "absent")); });
check(function () { return show(Object.getOwnPropertyDescriptor(p, "acc")); });
check(function () { return show(Object.getOwnPropertyDescriptor(p, "made")); });
check(function () { return show(Object.getOwnPropertyDescriptor(p, "slot")); });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(target, { getOwnPropertyDescriptor: function () { return undefined; } }), "fixed")); });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(target, { getOwnPropertyDescriptor: function () { return undefined; } }), "a")); });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(target, { getOwnPropertyDescriptor: function () { return 1; } }), "a")); });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(target, { getOwnPropertyDescriptor: function () { return answers.loose; } }), "fixed")); });
var sealed = Object.preventExtensions({ k: 1 });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(sealed, { getOwnPropertyDescriptor: function () { return undefined; } }), "k")); });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(sealed, { getOwnPropertyDescriptor: function () { return answers.a; } }), "new")); });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(target, {}), "fixed")); });
check(function () { return show(Object.getOwnPropertyDescriptor(new Proxy(target, { getOwnPropertyDescriptor: null }), "absent")); });
var out = parts.join("|") + "#" + log.join(",");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "an internal method forwards through a chain of proxies whose traps are undefined",
  async () =>
    agreesWithNode(
      `${CHECK}
var proto = { inherited: 7 }, base = Object.create(proto);
base.own = 1;
var inner = new Proxy(base, { get: function (t, k, r) { return k === "trapped" ? (r === outer) : t[k]; } });
var outer = new Proxy(inner, { get: undefined, has: null });
var plain = new Proxy(new Proxy(base, {}), {});
check(function () { return outer.trapped; });
check(function () { return outer.own; });
check(function () { return plain.own + plain.inherited; });
check(function () { return "own" in plain; });
check(function () { return delete plain.own; });
check(function () { return base.own; });
check(function () { return Object.getPrototypeOf(plain) === proto; });
check(function () { return Object.isExtensible(plain); });
check(function () { return Object.getOwnPropertyDescriptor(plain, "inherited"); });
check(function () { return Object.getPrototypeOf(new Proxy(new Proxy({}, { getPrototypeOf: function () { return proto; } }), {})) === proto; });
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "the target's own property and extensibility are read before the trap's descriptor runs its getters (§10.5.5)",
  async () =>
    agreesWithNode(
      `${CHECK}
function show(d) { return d === undefined ? "none" : [d.value, d.writable, d.enumerable, d.configurable].join(","); }
function reported(t, d) { return show(Object.getOwnPropertyDescriptor(new Proxy(t, { getOwnPropertyDescriptor: function () { return d; } }), "zz")); }
var a = {}, b = {}, c = Object.preventExtensions({ zz: 1 });
check(function () { return reported(a, { get configurable() { Object.preventExtensions(a); return true; }, value: 1 }); });
check(function () { return reported(b, { get configurable() { Object.defineProperty(b, "zz", { value: 1 }); return false; }, value: 1 }); });
check(function () { return reported(c, { get configurable() { delete c.zz; return true; }, value: 1, writable: true, enumerable: true }); });
var inner = new Proxy({}, {});
check(function () { return "x" in new Proxy(inner, { has: function () { return true; } }); });
check(function () { return delete new Proxy(inner, { deleteProperty: function () { return false; } }).x; });
check(function () { return Object.getPrototypeOf(new Proxy(inner, { getPrototypeOf: function () { return 1; } })); });
check(function () { return Reflect.preventExtensions(new Proxy(inner, { preventExtensions: function () { return false; } })); });
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "an operation a proxy does not answer yet, and a trap's check against a proxy target, are the run-time abort by name",
  async () => {
    await abortsAtRunTime(`var k = Object.keys(new Proxy({}, {}));`, runnerOptions(), "call of a Proxy");
    await abortsAtRunTime(
      `var d = Object.defineProperty(new Proxy({}, {}), "a", { value: 1 });`,
      runnerOptions(),
      "call of a Proxy",
    );
    await abortsAtRunTime(
      `var e = Object.isExtensible(new Proxy(new Proxy({}, {}), { isExtensible: function () { return true; } }));`,
      runnerOptions(),
      "a Proxy whose target is a Proxy",
    );
  },
  SLOW,
);
