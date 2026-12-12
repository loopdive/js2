// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7933 — on the Prepared path Map, Set, WeakMap and WeakSet (§24.1-24.4) are realm globals whose entries the realm
// stores natively, in insertion order: the constructors (with an array iterable), `get`/`set`/`add`/`has`/`delete`/
// `clear`/`forEach` and the `size` getter. The iterator-returning members and every Symbol-keyed part stay refused.
// Each compile takes seconds, so the sub-checks are batched into few programs.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

it(
  "Map and Set: SameValueZero keys, insertion order, size, array iterables, forEach under mutation, a replaced adder",
  async () =>
    agreesWithNode(
      `var m = new Map(); var o = {};
m.set("a", 1).set(o, 2).set(NaN, 3).set(-0, 4).set("a", 5);
var out = m.size + ":" + m.get("a") + m.get(o) + m.get(NaN) + m.get(0) + m.get(+0) + ":" + m.has("b") + m.has(o) + ":" + m.delete("a") + m.delete("a") + m.size + ":" + m.get("a");
m.clear(); out += ":" + m.size + m.has(o);
var m2 = new Map([["a", 1], ["b", 2], ["a", 3]]);
var log = ""; m2.forEach(function (v, k, mm) { log += k + "=" + v + (mm === m2) + (this === undefined) + ";"; });
out += "|" + m2.size + log + Object.prototype.toString.call(m2) + (m2 instanceof Map) + (Object.getPrototypeOf(m2) === Map.prototype) + typeof Map + (m2.constructor === Map);
var s = new Set([1, 2, 2, 3, "1"]);
out += "|" + s.size + ":" + s.has(1) + s.has("1") + s.has(4) + ":" + (s.add(4) === s) + s.size + s.delete(2) + s.delete(2) + s.size;
var log2 = ""; s.forEach(function (v, k, set) { log2 += v + (v === k) + (set === s) + ","; }); out += log2; s.clear(); out += s.size;
var s2 = new Set([1, 2, 3]); var log3 = "";
s2.forEach(function (v) { log3 += v; if (v === 1) { s2.delete(2); s2.add(4); } if (v === 4 && !s2.has(5)) s2.add(5); }); out += "|" + log3;
var added = ""; var orig = Set.prototype.add;
Set.prototype.add = function (v) { added += "a" + v; return orig.call(this, v * 2); };
var s3 = new Set([1, 2]); Set.prototype.add = orig;
out += "|" + added + s3.has(2) + s3.has(4) + s3.has(1) + s3.size;`,
      true,
      preparedOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it(
  "weak collections take object keys only; wrong receivers, calls without new and non-callable callbacks throw a TypeError",
  async () =>
    agreesWithNode(
      `function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }
var k1 = {}, k2 = function () {}; var wm = new WeakMap([[k1, 1]]); var ws = new WeakSet([k1]);
var out = "" + wm.get(k1) + wm.has(k2) + (wm.set(k2, 2) === wm) + wm.get(k2) + wm.delete(k1) + wm.has(k1) + ws.has(k1) + ws.has(k2) + (ws.add(k2) === ws) + ws.delete(k1) + ws.has(k1) + wm.get(1) + wm.has("x") + ws.delete(3);
out += "|" + t(function () { wm.set(1, 1); }) + t(function () { ws.add("a"); }) + t(function () { new WeakMap([[1, 2]]); }) + t(function () { new WeakSet([1]); });
out += "|" + t(function () { Map(); }) + t(function () { Set(); }) + t(function () { WeakMap(); }) + t(function () { WeakSet(); })
 + t(function () { Map.prototype.get.call({}, 1); }) + t(function () { Map.prototype.set.call(new Set(), 1, 2); }) + t(function () { Set.prototype.add.call(new Map(), 1); })
 + t(function () { Set.prototype.has.call(1, 1); }) + t(function () { new Map().forEach(1); }) + t(function () { new Set().forEach(); })
 + t(function () { new Map([1]); }) + t(function () { new Map(null); new Set(undefined); }) + t(function () { WeakMap.prototype.has.call(new Map(), {}); })
 + t(function () { Map.prototype.clear.call(new WeakMap()); });`,
      false,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "an iterable that is no realm array stops at the run-time abort instead of a wrong answer",
  async () => {
    expect(await abortsAtRunTime(`var s = new Set("ab");`, runnerOptions())).toBeDefined();
  },
  SLOW,
);
