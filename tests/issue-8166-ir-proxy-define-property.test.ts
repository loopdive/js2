// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8166 — on the Prepared path a proxy answers [[DefineOwnProperty]] (§10.5.6) for Object.defineProperty and
// Reflect.defineProperty: the trap gets a new descriptor object with only the fields the attributes had, its answer is
// checked against the target, and without a trap the define forwards (through a chain of proxies) to the target.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

const CHECK = `var parts = [];
function check(f) { try { parts.push(f()); } catch (e) { parts.push(e.constructor === TypeError ? "TypeError" : "other"); } }`;

it(
  "the defineProperty trap: its arguments, the descriptor object and the answers",
  async () =>
    agreesWithNode(
      `${CHECK}
var log = [], target = {}, handler = {
  defineProperty: function (t, k, d) {
    log.push([this === handler, t === target, k, Object.keys(d).join("+"), Object.getPrototypeOf(d) === Object.prototype].join(" "));
    d.value = "changed";
    return k !== "no";
  }
};
var p = new Proxy(target, handler);
check(function () { return Object.defineProperty(p, "a", { configurable: true, enumerable: true, writable: true, value: 1 }) === p; });
check(function () { return Reflect.defineProperty(p, "b", { get: undefined, set: function () {} }); });
check(function () { return Reflect.defineProperty(p, "no", {}); });
check(function () { return Object.defineProperty(p, "no", {}); });
check(function () { return Object.defineProperty(p, "c", 1); });
check(function () { return Object.defineProperty(p, "c", { get: 1 }); });
var order = [], attributes = {};
["enumerable", "configurable", "value", "writable"].forEach(function (name) {
  Object.defineProperty(attributes, name, { get: function () { order.push(name); return true; } });
});
var traced = new Proxy({}, { get defineProperty() { order.push("trap"); return function () { return true; }; } });
check(function () { return Reflect.defineProperty(traced, "d", attributes); });
check(function () { return Object.keys(target).length; });
var out = parts.join("|") + "#" + log.join(",") + "#" + order.join(",");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "the defineProperty trap's invariants against the target",
  async () =>
    agreesWithNode(
      `${CHECK}
var yes = function () { return true; };
var target = {};
Object.defineProperty(target, "fixed", { value: 1 });
Object.defineProperty(target, "open", { value: 1, writable: true, configurable: true });
Object.defineProperty(target, "slot", { value: 1, writable: true });
var p = new Proxy(target, { defineProperty: yes });
check(function () { return Reflect.defineProperty(p, "fixed", { value: 2 }); });
check(function () { return Reflect.defineProperty(p, "fixed", { value: 1 }); });
check(function () { return Reflect.defineProperty(p, "absent", { configurable: false }); });
check(function () { return Reflect.defineProperty(p, "absent", { value: 3 }); });
check(function () { return Reflect.defineProperty(p, "open", { configurable: false }); });
check(function () { return Reflect.defineProperty(p, "open", { value: 4 }); });
check(function () { return Reflect.defineProperty(p, "fixed", { configurable: false }); });
check(function () { return Reflect.defineProperty(p, "slot", { writable: false }); });
check(function () { return Reflect.defineProperty(p, "slot", { writable: true }); });
var locked = Object.preventExtensions({ here: 1 });
var q = new Proxy(locked, { defineProperty: yes });
check(function () { return Reflect.defineProperty(q, "new", { value: 1 }); });
check(function () { return Reflect.defineProperty(q, "here", { value: 2 }); });
check(function () { return Object.defineProperty(new Proxy({}, { defineProperty: 1 }), "x", {}); });
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a define without a trap forwards to the target, through proxies",
  async () =>
    agreesWithNode(
      `${CHECK}
var target = {};
var p = new Proxy(target, {});
check(function () { return Object.defineProperty(p, "a", { value: 1, enumerable: true }) === p; });
check(function () { return Reflect.defineProperty(p, "b", { value: 2 }); });
check(function () { return [target.a, target.b, Object.getOwnPropertyDescriptor(target, "b").writable].join(); });
check(function () { return Object.defineProperty(p, "a", { get: function () {} }); });
var calls = [];
var inner = new Proxy({}, { defineProperty: function (t, k) { calls.push(k); return k === "foo"; } });
var outer = new Proxy(inner, { defineProperty: null });
check(function () { return Reflect.defineProperty(outer, "foo", {}); });
check(function () { return Object.defineProperty(outer, "bar", {}); });
var out = parts.join("|") + "#" + calls.join(",");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "refusals stay named",
  async () => {
    await abortsAtRunTime(
      `var r = Reflect.defineProperty(new Proxy(Object.preventExtensions({}), {}), "a", { value: 1 });`,
      runnerOptions(),
      "Reflect.defineProperty where [[DefineOwnProperty]] may answer false",
    );
    await abortsAtRunTime(
      `var r = Reflect.defineProperty(new Proxy(new Proxy({}, {}), { defineProperty: function () { return true; } }), "a", {});`,
      runnerOptions(),
      "a Proxy whose target is a Proxy",
    );
    // ToPropertyDescriptor would read a proxy as an ordinary object: the realm's define's, and the kind chain's
    // where the IR tests the attributes' kind.
    await abortsAtRunTime(
      `var r = Object.defineProperty({}, "a", new Proxy({ value: 1 }, {}));`,
      runnerOptions(),
      "ToPropertyDescriptor of a Proxy",
    );
    for (const target of ["{}", "new Proxy({}, {})"])
      await abortsAtRunTime(
        `var r = Reflect.defineProperty(${target}, "a", new Proxy({ value: 1 }, {}));`,
        runnerOptions(),
        "call of a Proxy",
      );
  },
  SLOW,
);
