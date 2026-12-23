// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8376 — Object.prototype.toString on the Prepared path in a program that names `Symbol`: the tag is what the
// object's ordinary [[Get]] reads under @@toStringTag, where that is a String (§20.1.3.6 steps 15-17).
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const PRELUDE = "var S = Object.prototype.toString, r = [];\n";
// Two programs write a built-in prototype's tag, so node answers in a realm of its own.
const agrees = (body: string) =>
  agreesWithNode(PRELUDE + body + "\nvar out = r.join();", true, runnerOptions(), freshRealmOut);

it(
  "reads an own, an inherited and an accessor's tag once, and keeps the builtinTag of any other value",
  async () =>
    agrees(`var o = {}; Object.defineProperty(o, Symbol.toStringTag, { value: "T" });
r.push(Object.prototype.toString.call(o), S.call(o), S.call(Object.create(o)), "" + Object.create(o));
var log = [], g = { get [Symbol.toStringTag]() { log.push(this === g); return "z"; } };
r.push(S.call(g), log.join("/"));
class K { get [Symbol.toStringTag]() { return "K"; } }
r.push("" + new K(), S.call(K.prototype), S.call(K));
var tags = [1, null, undefined, true, {}, Symbol("x"), new String("s")];
for (var i = 0; i < tags.length; i++) { var a = [], b = {}; a[Symbol.toStringTag] = b[Symbol.toStringTag] = tags[i]; r.push(S.call(a), S.call(b)); }
var t = {}; Object.defineProperty(t, Symbol.toStringTag, { get: function () { throw new RangeError("t"); } });
try { S.call(t); r.push("no"); } catch (e) { r.push(e instanceof RangeError); }`),
  SLOW,
);

it(
  "reads a function's, an array's, an error's, a date's and a regular expression's own tag",
  async () =>
    agrees(`var all = [function () {}, [], new Error("e"), new Date(0), /x/, new Number(1), new Uint8Array(1), new Map()];
for (var i = 0; i < all.length; i++) {
  r.push(S.call(all[i]));
  Object.defineProperty(all[i], Symbol.toStringTag, { value: "own" + i });
  r.push(S.call(all[i]));
}
r.push(S.call(Date), S.call(Map), S.call(Date.prototype), S.call(RegExp.prototype));`),
  SLOW,
);

it(
  "reads a primitive's tag from its prototype, and the root's",
  async () =>
    agrees(`Boolean.prototype[Symbol.toStringTag] = "b";
Object.defineProperty(Number.prototype, Symbol.toStringTag, { get: function () { "use strict"; return typeof this; }, configurable: true });
r.push(S.call(true), S.call(1), S.call(new Number(1)), S.call("s"));
Object.defineProperty(Symbol.prototype, Symbol.toStringTag, { value: 4 });
r.push(S.call(Symbol()));
Object.prototype[Symbol.toStringTag] = "root";
r.push(S.call({}), S.call([]), S.call("s"), S.call(function () {}), S.call(undefined), S.call(null));`),
  SLOW,
);

it(
  "takes an operand of any static type in the spelled-out call",
  async () =>
    agrees(`function f(a) { var n = 1; let s = "x"; r.push(Object.prototype.toString.call(n), Object.prototype.toString.call(s), Object.prototype.toString.call(n < a)); }
f(2);
r.push(Object.prototype.toString.call(true), Object.prototype.toString.call(9), Object.prototype.toString.call(""), Object.prototype.toString.call(null));
r.push(Object.prototype.toString.call({}), Object.prototype.toString.call([1]), Object.prototype.toString.call(function () {}), Object.prototype.toString.call(f));`),
  SLOW,
);

it(
  "reads the built-in objects' tags as properties a program can redefine and delete",
  async () =>
    agrees(`r.push(S.call(Math), S.call(JSON), S.call(new Map()), S.call(new Set()), S.call(new WeakMap()), S.call(new WeakSet()));
Object.defineProperty(JSON, Symbol.toStringTag, { value: "J" });
delete Math[Symbol.toStringTag];
delete Map.prototype[Symbol.toStringTag];
r.push(S.call(JSON), S.call(Math), S.call(new Map()));
var P = [Set.prototype, WeakSet.prototype, ArrayBuffer.prototype, DataView.prototype];
for (var i = 0; i < P.length; i++) {
  var d = Object.getOwnPropertyDescriptor(P[i], Symbol.toStringTag);
  r.push(d.value, d.writable, d.enumerable, d.configurable, S.call(P[i]));
}
function* gen() {}
r.push(S.call(gen), S.call(gen()));
delete Object.getPrototypeOf(gen)[Symbol.toStringTag];
r.push(S.call(gen));`),
  SLOW,
);

it(
  "asks a proxy: IsArray and IsCallable of its target, then its own [[Get]]",
  async () =>
    agrees(`var log = [], p = new Proxy({}, { get: function (t, k, receiver) { log.push(k === Symbol.toStringTag, receiver === p); return "PX"; } });
r.push(S.call(p), log.join("/"));
var t = {}; t[Symbol.toStringTag] = "TT";
r.push(S.call(new Proxy(t, {})), S.call(new Proxy({}, {})), S.call(new Proxy(new Error("e"), {})));
r.push(S.call(new Proxy([], {})), S.call(new Proxy(new Proxy([], {}), {})), S.call(new Proxy(function () {}, {})));
r.push(S.call(new Proxy([], { get: function () { return 1; } })), S.call(new Proxy(function* () {}, {})));`),
  SLOW,
);

it(
  "asks a proxy in a program without `Symbol`, whose `get` trap receives the key",
  async () =>
    agrees(`var keys = [], p = new Proxy([], { get: function (t, k) { keys.push(typeof k); return "PX"; } });
r.push(S.call(new Proxy([], {})), S.call(p), keys.join("/"));`),
  SLOW,
);

it(
  "ends at the run-time abort for the global object, whose tag is the host's",
  async () => {
    for (const receiver of ["globalThis", "this", "(function () { return this; })()"]) {
      const source = `Symbol("s"); Object.prototype.toString.call(${receiver});`;
      await abortsAtRunTime(source, runnerOptions(), "Object.prototype.toString of the global object");
    }
  },
  SLOW,
);

// Each program runs without and with a name for the key: the initial tags, then the read of the property.
it(
  "tags %IteratorPrototype%, its heirs, a generator of each kind and a Set as node does",
  async () => {
    const values = `var IP = Object.getPrototypeOf(Object.getPrototypeOf([].values()));
function* g() {} async function* a() {}
var all = [IP, Object.create(IP), [].values(),
  g, g(), a, a(), Object.getPrototypeOf(a), Object.getPrototypeOf(a.prototype), new Set([1]), new Set().values(), Set.prototype];
for (var i = 0; i < all.length; i++) r.push(S.call(all[i]));`;
    await agrees(values);
    await agrees(`var n = typeof Symbol.toStringTag;\n${values}
var o = Object.create(IP); Object.defineProperty(o, Symbol.toStringTag, { value: "own" }); r.push(S.call(o));`);
  },
  SLOW,
);

// Whoever makes this callable: a revoked proxy's IsArray throws, which `proxyTag` (dynamic-proxy.ts) does not do.
it(
  "ends at the run-time abort for a revocable proxy",
  async () =>
    abortsAtRunTime(
      "typeof Symbol; Object.prototype.toString.call(Proxy.revocable([], {}).proxy);",
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    ),
  SLOW,
);

it(
  "holds the console's tag as a property a program can read and redefine",
  async () =>
    agreesWithNode(
      `var S = Object.prototype.toString, r = [typeof console.log, S.call(console)];
var d = Object.getOwnPropertyDescriptor(console, Symbol.toStringTag);
r.push(d.value, d.writable, d.enumerable, d.configurable);
Object.defineProperty(console, Symbol.toStringTag, { value: "mine", configurable: true });
r.push(S.call(console));
Object.defineProperty(console, Symbol.toStringTag, { value: d.value });
var out = r.join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "calls a species getter in a program that holds one collection only",
  async () =>
    agrees(`new Set([1]);
r.push(Object.getOwnPropertyDescriptor(Set, Symbol.species).get.call(3));`),
  SLOW,
);
