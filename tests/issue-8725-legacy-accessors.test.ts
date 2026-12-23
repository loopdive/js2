// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8725 — Object.prototype's `__defineGetter__`, `__defineSetter__`, `__lookupGetter__` and `__lookupSetter__`
// (§B.2.2.2-5) on the Prepared path. Each program prints; the reference is node running the same script. Each compile
// takes seconds, so the sub-checks share few programs.
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const NAME_OF_THROWN = `function t(f) { try { f(); return "ok"; } catch (e) { return typeof e === "string" ? e : e.constructor.name; } }\n`;

it(
  "define: the property's attributes, the other half kept, the order of the checks and the thrown errors",
  async () =>
    printsAsNode(
      `${NAME_OF_THROWN}var o = { x: 1 }; var stored; var get = function () { return this.x + 6; };
print(o.__defineGetter__("k", get) + "" + o.k);
o.__defineSetter__("k", function (v) { stored = v; }); o.k = 4;
var d = Object.getOwnPropertyDescriptor(o, "k");
print("" + stored + (d.get === get) + typeof d.set + d.enumerable + d.configurable + Object.keys(o).join());
o.__defineGetter__("x", get); print(typeof Object.getOwnPropertyDescriptor(o, "x").get);
var log = "";
var key = { toString: function () { log += "key"; return "n"; } };
print(t(function () { o.__defineGetter__(key, 5); }) + log);
o.__defineGetter__(key, get); print(log + ("n" in o));
print(t(function () { Object.freeze({}).__defineSetter__("a", get); }));
print(t(function () { Object.prototype.__defineGetter__.call(undefined, key, get); }) + log);
print(t(function () { Object.prototype.__lookupSetter__.call(null, key); }) + log);
var f = function () {}; f.__defineGetter__("own", get); print(typeof f.__lookupGetter__("own"));
print("" + Object.prototype.__defineGetter__.length + Object.prototype.__lookupSetter__.name);`,
    ),
  SLOW,
);

it(
  "lookup: the first own property on the chain decides, a data property hides an accessor, a Symbol and a polluted root",
  async () =>
    printsAsNode(
      `var g = function () {}, s = function (v) {}; var sym = Symbol("s");
var root = Object.defineProperty({}, "a", { get: g, set: s, configurable: true });
Object.defineProperty(root, sym, { get: g });
var middle = Object.create(root); var leaf = Object.create(middle);
print("" + (leaf.__lookupGetter__("a") === g) + (leaf.__lookupSetter__("a") === s) + (leaf.__lookupGetter__(sym) === g));
print("" + leaf.__lookupSetter__(sym) + leaf.__lookupGetter__("none"));
Object.defineProperty(middle, "a", { value: 1, configurable: true });
Object.prototype.get = g;
print("" + leaf.__lookupGetter__("a") + leaf.__lookupSetter__("a"));
delete Object.prototype.get;
Object.defineProperty(middle, "a", { set: s });
print("" + leaf.__lookupGetter__("a") + (leaf.__lookupSetter__("a") === s));
print("" + Object.create(null, { b: { get: g } }).b);`,
    ),
  SLOW,
);

it(
  "a proxy's traps run for both halves, and what they throw passes",
  async () =>
    printsAsNode(
      `${NAME_OF_THROWN}var g = function () {}; var log = "";
var target = Object.defineProperty({}, "a", { get: g, configurable: true });
var p = new Proxy(Object.create(target), {
  getOwnPropertyDescriptor: function (o, k) { log += "own" + k; return Reflect.getOwnPropertyDescriptor(o, k); },
  getPrototypeOf: function (o) { log += "proto"; return Reflect.getPrototypeOf(o); },
  defineProperty: function (o, k, d) { log += "define" + Object.keys(d).join(); return Reflect.defineProperty(o, k, d); }
});
print((p.__lookupGetter__("a") === g) + log);
log = ""; p.__defineSetter__("b", function (v) {}); print(log + typeof p.__lookupSetter__("b"));
var bad = new Proxy({}, { getPrototypeOf: function () { throw "trap"; }, defineProperty: function () { return false; } });
print(t(function () { bad.__lookupGetter__("a"); }) + t(function () { bad.__defineGetter__("a", g); }));`,
    ),
  SLOW,
);
