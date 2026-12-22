// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8462 — `__proto__: value` in an object literal on the Prepared path sets the literal's [[Prototype]]: an object or
// null links, any other value is ignored, and no property is defined. Its value is evaluated at its place.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

it(
  "links an object or null, ignores a primitive, and leaves the computed, shorthand and method forms properties",
  async () =>
    agrees(`var log = []; function v(x) { log.push(x); return x; }
var g = { get a() { return this.b; }, set c(x) { this.d = x; } };
var o = { x: v(1), __proto__: v(g), b: v(2), c: 5 };
var n = { __proto__: null }, num = { __proto__: 5 }, und = { __proto__: undefined }, str = { "__proto__": "s" };
var comp = { ["__proto__"]: 3 }, __proto__ = 4, short = { __proto__ }, meth = { __proto__() { return 6; } };
var own = Object.prototype.hasOwnProperty, proto = Object.getPrototypeOf, each = [];
for (var k in o) each.push(k);
var out = [o.a, own.call(o, "c"), o.c, own.call(o, "a"), own.call(o, "__proto__"), log.length, log[1] === g, proto(o) === g,
  proto(n) === null, proto(num) === Object.prototype, proto(und) === Object.prototype, proto(str) === Object.prototype,
  own.call(comp, "__proto__"), comp["__proto__"], own.call(short, "__proto__"), short["__proto__"],
  own.call(meth, "__proto__"), meth["__proto__"](), Object.keys(o).join("|"), "a" in o, g.isPrototypeOf(o), each.join("|")].join();`),
  SLOW,
);

it(
  "is on the chain of ToPrimitive, instanceof, a frozen prototype's write and a nested literal",
  async () =>
    agrees(`var base = { toString: function () { return "base"; } }, t = [];
t.push("" + { __proto__: base }, { __proto__: { valueOf: function () { return 42; } } } + 1);
try { t.push("" + { __proto__: null }); } catch (e) { t.push(e instanceof TypeError); }
var deep = { __proto__: { __proto__: { z: 9 } } }; t.push(deep.z); deep.z = 1; t.push(Object.keys(deep).join());
var e = { __proto__: Error.prototype, message: "q", name: "N" }; t.push(String(e), e instanceof Error);
var w = { __proto__: Object.freeze({ a: 1 }) }; w.a = 2; t.push(w.a);
function mk(p) { return { __proto__: p, x: 1 }; }
t.push(mk(deep).z, mk(7).x, Object.getPrototypeOf(mk(7)) === Object.prototype);
try { mk((function () { throw 7; })()); } catch (x) { t.push(x); }
var out = t.join("~");`),
  SLOW,
);

it(
  "stops at a named abort where the prototype is no ordinary object",
  async () =>
    void (await abortsAtRunTime(
      `var o = { __proto__: function () {} }; if (typeof o !== "object") throw 1;`,
      runnerOptions(),
      "an object literal whose prototype is a function",
    )),
  SLOW,
);
