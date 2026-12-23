// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7979 — on the Prepared path `Reflect` is a realm global (§28.1): an ordinary object with its 13 functions as
// non-enumerable members of the right `name` and `length`. The native ones agree with node: `construct` (the
// test262 harness's `isConstructor`), `apply`, `has`, the descriptor, prototype and extensibility queries and
// `defineProperty`. Each requires an object target (a TypeError, never ToObject). What the realm cannot answer is
// the run-time abort by name. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const IS_CONSTRUCTOR = `function isConstructor(f) {
  try { Reflect.construct(function () {}, [], f); } catch (e) { return false; }
  return true;
}`;

it(
  "Reflect is an ordinary object whose functions carry their name, length and non-enumerable descriptors",
  async () =>
    agreesWithNode(
      `var names = ["apply", "construct", "defineProperty", "deleteProperty", "get", "getOwnPropertyDescriptor",
  "getPrototypeOf", "has", "isExtensible", "ownKeys", "preventExtensions", "set", "setPrototypeOf"];
var parts = [typeof Reflect, Object.getPrototypeOf(Reflect) === Object.prototype, Object.prototype.toString.call(Reflect)];
for (var i = 0; i < names.length; i++) {
  var d = Object.getOwnPropertyDescriptor(Reflect, names[i]);
  parts.push(typeof d.value, d.value.name, d.value.length, d.writable, d.enumerable, d.configurable);
}
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "Reflect.construct: the harness's isConstructor, newTarget's prototype, the list and the TypeErrors",
  async () =>
    agreesWithNode(
      `${IS_CONSTRUCTOR}
function F(a, b) { this.s = a + b; }
F.prototype.k = 7;
function G() {}
G.prototype.g = 9;
var o = Reflect.construct(F, [1, 2]), p = Reflect.construct(F, { length: 2, 0: 3, 1: 4 }, G);
var parts = [isConstructor(function () {}), isConstructor(() => 1), isConstructor(Reflect.apply), isConstructor({}.hasOwnProperty),
  isConstructor(Math.sin), isConstructor(Reflect.get), isConstructor(Object), isConstructor(Error), isConstructor(Symbol),
  o.s, o.k, o instanceof F, p.s, p.g, p instanceof G, p instanceof F];
try { Reflect.construct(F, 1); } catch (e) { parts.push(e.constructor === TypeError); }
try { Reflect.construct(1, []); } catch (e) { parts.push(e.constructor === TypeError); }
try { Reflect.construct(F, [], 1); } catch (e) { parts.push(e.constructor === TypeError); }
var sin = Math.sin;
try { new sin(); } catch (e) { parts.push(e.constructor === TypeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "Reflect.apply: Call over an array-like list; a non-callable target and an absent list are TypeErrors",
  async () =>
    agreesWithNode(
      `function f(a, b) { return this.x + a + b; }
var parts = [Reflect.apply(f, { x: 1 }, [2, 3]), Reflect.apply(f, { x: "a" }, { length: 2, 0: "b", 1: "c" })];
try { Reflect.apply(f, null); } catch (e) { parts.push(e.constructor === TypeError); }
try { Reflect.apply(1, null, []); } catch (e) { parts.push(e.constructor === TypeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "has, getOwnPropertyDescriptor, getPrototypeOf, isExtensible, preventExtensions and defineProperty",
  async () =>
    agreesWithNode(
      `var o = { a: 1 }, f = function () {};
var d = Reflect.getOwnPropertyDescriptor(o, "a");
var parts = [Reflect.has(o, "a"), Reflect.has(o, "b"), Reflect.has(o, "toString"),
  Reflect.getPrototypeOf(o) === Object.prototype, Reflect.getPrototypeOf(f) === Function.prototype,
  d.value, d.writable, d.enumerable, d.configurable, Reflect.getOwnPropertyDescriptor(o, "zz"),
  Reflect.defineProperty(o, "p", { value: 42 }), o.p, Object.getOwnPropertyDescriptor(o, "p").writable,
  Reflect.defineProperty(o, "a", { value: 5 }), o.a,
  Reflect.isExtensible(o), Reflect.preventExtensions(o), Reflect.isExtensible(o)];
var calls = [function () { Reflect.has(1, "a"); }, function () { Reflect.getPrototypeOf(1); },
  function () { Reflect.isExtensible("s"); }, function () { Reflect.preventExtensions(true); },
  function () { Reflect.getOwnPropertyDescriptor(undefined, "a"); }, function () { Reflect.defineProperty(1, "a", {}); },
  function () { Reflect.defineProperty({}, "a", 1); }];
for (var i = 0; i < calls.length; i++) {
  try { calls[i](); parts.push("none"); } catch (e) { parts.push(e.constructor === TypeError); }
}
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "review blocker: Reflect.defineProperty on a function target defines the property",
  async () =>
    agreesWithNode(
      `function F() {}
var arrow = () => 1;
var parts = [Reflect.defineProperty(F, "length", { value: 3 }), F.length, Reflect.defineProperty(arrow, "q", { value: 1 }),
  arrow.q, Reflect.defineProperty(F, "k", { value: 4 }), F.k, Object.getOwnPropertyDescriptor(F, "k").writable];
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "review blocker: Reflect.construct called through a value takes newTarget only where the call passes one",
  async () =>
    agreesWithNode(
      `function F(a) { this.a = a; }
function G() {}
G.prototype.g = 5;
var c = Reflect.construct;
var o = c(F, [4]), p = c(F, [6], G), q = Reflect.construct.call(null, F, [7]), r = Reflect.construct.apply(null, [F, [8]]);
var parts = [o.a, o instanceof F, p.a, p.g, p instanceof G, q.a, q instanceof F, r.a, r instanceof F];
try { c(F, [1], undefined); parts.push("none"); } catch (e) { parts.push(e.constructor === TypeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a member name only Reflect catalogues still misses on an object of a program that does not name Reflect",
  async () =>
    agreesWithNode(
      `var o = {}, d = Object.getOwnPropertyDescriptor({ get a() { return 1; } }, "a");
delete d.get;
var out = [("get" in d), ("set" in o), ("has" in o), ("ownKeys" in o), ("construct" in o), ("deleteProperty" in o)].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "what the realm cannot answer is the run-time abort by name",
  async () => {
    await abortsAtRunTime(
      `var o = {};
Object.defineProperty(o, "x", { value: 1 });
var r = Reflect.defineProperty(o, "x", { value: 2 });`,
      runnerOptions(),
      "Reflect.defineProperty where [[DefineOwnProperty]] may answer false",
    );
    await abortsAtRunTime(
      `function f() {}
var r = Reflect.construct(Date, [], f);`,
      runnerOptions(),
      "Reflect.construct of a built-in target",
    );
    await abortsAtRunTime(
      `function f() {}
var r = Reflect.setPrototypeOf({ a: 1 }, null);`,
      runnerOptions(),
    );
  },
  SLOW,
);
