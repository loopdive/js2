// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8005 — on the Prepared path Reflect.get, Reflect.set and Reflect.deleteProperty are the member access of their object
// target by a computed key (the realm's [[Get]] with the Receiver, [[Set]] answering its Boolean, [[Delete]]), and
// Reflect.ownKeys is the realm's own-key list with Symbols. Each agrees with node; a Receiver other than the target of
// Reflect.set is the run-time abort by name. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "Reflect.get: data, an accessor with the Receiver, Symbol and computed keys, a key's toString, the TypeError",
  async () =>
    agreesWithNode(
      `var s = Symbol("s");
var o = { a: 1, get g() { return this.v; }, v: "own" };
o[s] = 7;
var key = { toString: function () { return "a"; } };
var parts = [Reflect.get(o, "a"), Reflect.get(o, "missing"), Reflect.get(o, "g"), Reflect.get(o, "g", { v: "receiver" }),
  Reflect.get(o, s), Reflect.get(o, key), Reflect.get([5, 6], 1), Reflect.get(Object.create(o), "a")];
try { Reflect.get(1, "a"); } catch (e) { parts.push(e.constructor === TypeError); }
var get = Reflect.get;
parts.push(get(o, "g", { v: "through a value" }), get(o, "g"));
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "Reflect.set: a data property, a setter, read-only and setter-less properties answer the Boolean",
  async () =>
    agreesWithNode(
      `var log = [];
var o = { a: 1, set w(v) { log.push(v); } };
Object.defineProperty(o, "ro", { value: 1, writable: false });
Object.defineProperty(o, "getOnly", { get: function () { return 0; } });
var s = Symbol("s");
var parts = [Reflect.set(o, "a", 2), o.a, Reflect.set(o, "n", 3), o.n, Reflect.set(o, "w", 4), log.join(),
  Reflect.set(o, "ro", 5), o.ro, Reflect.set(o, "getOnly", 6), Reflect.set(o, s, 8), o[s],
  Reflect.set(o, "a", 9, o), o.a];
try { Reflect.set(null, "a", 1); } catch (e) { parts.push(e.constructor === TypeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "Reflect.deleteProperty and Reflect.ownKeys",
  async () =>
    agreesWithNode(
      `var s = Symbol("s");
var o = { b: 1, a: 2, 1: 3, 0: 4 };
o[s] = 5;
Object.defineProperty(o, "fixed", { value: 1, configurable: false });
var keys = Reflect.ownKeys(o);
var parts = [keys.length, [keys[0], keys[1], keys[2], keys[3], keys[4]].join(), keys[5] === s,
  Reflect.deleteProperty(o, "b"), "b" in o, Reflect.deleteProperty(o, "fixed"), "fixed" in o,
  Reflect.deleteProperty(o, "absent"), Reflect.deleteProperty(o, s), Reflect.ownKeys(o).length, Reflect.ownKeys([]).join()];
try { Reflect.ownKeys("ab"); } catch (e) { parts.push(e.constructor === TypeError); }
try { Reflect.deleteProperty(undefined, "a"); } catch (e) { parts.push(e.constructor === TypeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "Reflect.set with a Receiver other than its target is the run-time abort by name",
  async () => {
    await abortsAtRunTime(
      `var r = Reflect.set({ a: 1 }, "a", 2, {});`,
      runnerOptions(),
      "Reflect.set with a receiver other than its target",
    );
  },
  SLOW,
);

it(
  "strict code: Reflect.set and Reflect.deleteProperty answer false without a TypeError; inherited accessors; a primitive Receiver",
  async () =>
    agreesWithNode(
      `var log = [];
var proto = { set w(v) { log.push(typeof this, v); }, get r() { return 1; } };
var o = Object.create(proto);
Object.defineProperty(o, "ro", { value: 1, writable: false });
Object.defineProperty(o, "fixed", { value: 1, configurable: false });
var strict = function () {
  "use strict";
  return [Reflect.set(o, "ro", 5), o.ro, Reflect.deleteProperty(o, "fixed"), "fixed" in o].join();
};
var g = { get sloppy() { return typeof this; }, get strict() { "use strict"; return typeof this; }, v: 1 };
var parts = [strict(), Reflect.set(o, "w", 4), log.join(), Object.prototype.hasOwnProperty.call(o, "w"),
  Reflect.get(o, "w"), Reflect.set(o, "r", 2), o.r,
  Reflect.get(g, "sloppy", 5), Reflect.get(g, "strict", 5), Reflect.get(g, "strict", "s"), Reflect.get(g, "v", true)];
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
