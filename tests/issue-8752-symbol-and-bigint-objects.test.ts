// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8752 — on the Prepared path ToObject of a Symbol or a BigInt is an object, wherever a program can reach it. Each
// program computes `out`; node evaluates the same source for the answer.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const THROWN = `function thrown(f) { try { f(); return "none"; } catch (e) { return e.name + ": " + e.message; } }
`;

it.each([
  [
    "a Symbol object: identity, prototype, data and description",
    `var s = Symbol("d"), o = Object(s);
var out = [typeof o, o === s, Object(o) === o, Object(s) === o, o instanceof Symbol,
  Object.getPrototypeOf(o) === Symbol.prototype, o.valueOf() === s, o.toString(), o.description,
  Object.keys(o).length].join();`,
  ],
  [
    "a BigInt object, whose radix and conversions are its value's",
    `var o = Object(255n);
var out = [typeof o, o === 255n, o instanceof BigInt, Object.getPrototypeOf(o) === BigInt.prototype,
  o.valueOf() === 255n, o.toString(16), String(o)].join();`,
  ],
  [
    "an object is ordinary, and its prototype is the one a primitive reads through",
    `var s = Symbol("d"), o = Object(s);
Object.getPrototypeOf(o).shared = 7;
o.own = 2;
var out = [s.shared, o.shared, o.own, Object.keys(o).join()].join();`,
  ],
  [
    "Object.prototype.toString reads the live tag",
    `function tag(v) { return Object.prototype.toString.call(v); }
var o = Object(1n), s = Object(Symbol()), before = [tag(o), tag(s)].join();
Object.defineProperty(BigInt.prototype, Symbol.toStringTag, { value: "Mine", configurable: true });
Object.defineProperty(Symbol.prototype, Symbol.toStringTag, { value: null });
var out = before + [tag(o), tag(s), tag(1n), tag(Symbol())].join();`,
  ],
  [
    "a method called on another value is its TypeError",
    `var sym = Object(Symbol()), big = Object(1n), names = [];
var values = [1, "a", {}, undefined, sym, big];
for (var i = 0; i < values.length; i++) {
  names.push(thrown(function () { Symbol.prototype.valueOf.call(values[i]); }));
  names.push(thrown(function () { BigInt.prototype.toString.call(values[i]); }));
}
var out = names.join("|");`,
  ],
  [
    "Symbol.prototype's @@toPrimitive is not writable, and can be shadowed or deleted",
    `var o = Object(Symbol("a")), own = Object(Symbol("b")), strict;
o[Symbol.toPrimitive] = thrown;
strict = thrown(function () { "use strict"; o[Symbol.toPrimitive] = thrown; }).slice(0, 9);
Object.defineProperty(own, Symbol.toPrimitive, { value: function (hint) { return hint; } });
var out = [o[Symbol.toPrimitive] === thrown, strict, String(own), delete Symbol.prototype[Symbol.toPrimitive],
  String(o)].join();`,
  ],
  [
    "the description getter takes an object",
    `var get = Object.getOwnPropertyDescriptor(Symbol.prototype, "description").get;
var out = [get.call(Object(Symbol("x"))), get.call(Symbol("y")), get.call(Object(Symbol())),
  thrown(function () { get.call(Object(1n)); }).slice(0, 9)].join();`,
  ],
  [
    "JSON.stringify writes a Symbol object and throws for a BigInt object",
    `var out = [JSON.stringify([Object(Symbol())]),
  thrown(function () { JSON.stringify(Object(1n)); }).slice(0, 9)].join();`,
  ],
  [
    "Object.assign onto a Symbol or a BigInt answers its object",
    `var s = Symbol("q"), a = Object.assign(s, { x: 1 }), b = Object.assign(5n, { x: 2 });
var out = [typeof a, a.x, a.valueOf() === s, Object.getPrototypeOf(a) === Symbol.prototype, typeof b, b.x, b.valueOf() === 5n,
  Object.getPrototypeOf(b) === BigInt.prototype].join();`,
  ],
  [
    "functions that name neither kind are given one as an unknown value",
    `function box() { return this; }
function count(v) { return Array.prototype.indexOf.call(v, 1); }
var values = [Symbol("q"), 3n, 4, true], out = [];
for (var i = 0; i < values.length; i++)
  out.push(typeof box.call(values[i]), box.call(values[i]).valueOf() === values[i], count(values[i]),
    typeof Object.prototype.valueOf.call(values[i]));
out = out.join();`,
  ],
  [
    "the realm's @@toPrimitive, which an assignment leaves and a definition replaces",
    `var s = Symbol("k"), o = Object(s), out = [o == s];
out.push(thrown(function () { o[Symbol.toPrimitive] = thrown; String(o); }));
Object.defineProperty(o, Symbol.toPrimitive, { value: function (hint) { return hint; } });
out.push(String(o), o + ""); out = out.join();`,
  ],
])(
  "%s",
  async (_, source) => {
    // Some rows write a built-in.
    await agreesWithNode(THROWN + source, true, runnerOptions(), freshRealmOut);
  },
  SLOW,
);

// (#8903) A program that reads @@toPrimitive by name holds it with its algorithm (the row above).
it.each(["o == s", "({})[o]", "[thrown(function () { String(o); })]"])(
  "ToPrimitive of a Symbol object is the run-time abort in a program that does not read @@toPrimitive by name: %s",
  async (use) => {
    await abortsAtRunTime(
      `${THROWN}var s = Symbol("k"), o = Object(s); var out = String(${use});`,
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    );
  },
  SLOW,
);

it.each([
  ["a symbol", 'Symbol("q")'],
  ["a bigint", "5n"],
])(
  "Object.assign onto %s in a program that holds no object of it is a run-time abort",
  async (kind, value) => {
    await abortsAtRunTime(
      `${THROWN}var out = thrown(function () { Object.assign(${value}, { x: 1 }).valueOf(); });`,
      runnerOptions(),
      `no ToObject carrier for ${kind}`,
    );
  },
  SLOW,
);
