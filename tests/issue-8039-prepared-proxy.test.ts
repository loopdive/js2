// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8039 — on the Prepared path `Proxy` is a realm constructor (§28.2) and a proxy a carrier kind of its own (§10.5).
// The member access, `in` and Reflect's get/set/has/deleteProperty look up the handler's trap, call it with the
// specification's arguments and check its answer against the target (the invariants of §10.5.7-10.5.10), or run the
// internal method on the target without a trap. Unsupported operations still abort by name.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "the get, set, has and deleteProperty traps: their arguments, their answers and the order of the calls",
  async () =>
    agreesWithNode(
      `var log = [], target = { a: 1, b: 2 };
var handler = {
  get: function (t, k, r) { log.push("get " + String(k) + " " + (t === target) + " " + (r === p)); return k === "x" ? 42 : t[k]; },
  set: function (t, k, v, r) { log.push("set " + k + " " + v + " " + (r === p)); t[k] = v * 2; return k !== "no"; },
  has: function (t, k) { log.push("has " + k + " " + (this === handler)); return k === "zz"; },
  deleteProperty: function (t, k) { log.push("delete " + k); return delete t[k]; }
};
var p = new Proxy(target, handler);
var parts = [typeof p, p.x, p.a, p["b"], "zz" in p, "a" in p];
p.c = 5;
p.no = 1;
parts.push(target.c, target.no, delete p.a, target.a, Reflect.get(p, "x"), Reflect.has(p, "zz"),
  Reflect.set(p, "d", 1), Reflect.set(p, "no", 1), Reflect.deleteProperty(p, "b"), target.b);
(function () { "use strict"; try { p.no = 3; } catch (e) { parts.push(e.constructor === TypeError); } })();
var out = parts.join("|") + "#" + log.join(",");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "without a trap the internal method runs on the target; Proxy's TypeErrors",
  async () =>
    agreesWithNode(
      `var target = { a: 1, get g() { return this; } };
var p = new Proxy(target, {}), q = new Proxy(target, { get: undefined, has: null });
var parts = [p.a, p.missing, "a" in p, "g" in q, q.a, p.g === p, delete p.a, target.a, typeof Proxy, Proxy.length, Proxy.name];
try { Proxy({}, {}); } catch (e) { parts.push(e.constructor === TypeError); }
try { new Proxy(1, {}); } catch (e) { parts.push(e.constructor === TypeError); }
try { new Proxy({}, null); } catch (e) { parts.push(e.constructor === TypeError); }
try { new Proxy({}, { get: 1 }).a; } catch (e) { parts.push(e.constructor === TypeError); }
try { new Proxy({}, { get: function () { throw new RangeError("r"); } }).a; } catch (e) { parts.push(e.constructor === RangeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "the invariants: a trap may not misreport a non-configurable or a non-extensible target's own property",
  async () =>
    agreesWithNode(
      `var fixed = {};
Object.defineProperty(fixed, "v", { value: 1 });
Object.defineProperty(fixed, "w", { value: 1, writable: true });
Object.defineProperty(fixed, "s", { get: function () { return 1; } });
var parts = [];
function check(f) { try { parts.push(f()); } catch (e) { parts.push(e.constructor === TypeError ? "TypeError" : "other"); } }
var two = new Proxy(fixed, { get: function () { return 2; }, set: function () { return true; },
  has: function () { return false; }, deleteProperty: function () { return true; } });
check(function () { return two.v; });
check(function () { return two.w; });
check(function () { return two.s; });
check(function () { return new Proxy(fixed, { get: function () { return 1; } }).v; });
check(function () { return Reflect.set(two, "v", 2); });
check(function () { return Reflect.set(two, "v", 1); });
check(function () { return Reflect.set(two, "s", 1); });
check(function () { return "v" in two; });
check(function () { return "nope" in two; });
check(function () { return delete two.v; });
var open = { k: 1 };
Object.preventExtensions(open);
var locked = new Proxy(open, { has: function () { return false; }, deleteProperty: function () { return true; } });
check(function () { return "k" in locked; });
check(function () { return delete locked.k; });
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "freezes its target and forwards calls to callable targets",
  async () => {
    await agreesWithNode(
      `var t = { a: 1 }; var p = new Proxy(t, {}); var out = (Object.freeze(p) === p) + ":" + Object.isFrozen(t);`,
      true,
      runnerOptions(),
    );
    // (#8559) A [[Set]] without a set trap is OrdinarySet with the proxy as its Receiver.
    await agreesWithNode(
      `var t = {}; var p = new Proxy(t, {}); p.a = 1; var out = p.a + ":" + t.a;`,
      true,
      runnerOptions(),
    );
    await agreesWithNode(
      `var p = new Proxy(function () {return 6;}, {}); var out = typeof p + ":" + p();`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);
