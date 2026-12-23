// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7934 — on the Prepared path a Symbol is a value of the dynamic carrier (§20.4): `Symbol(description)` makes one
// with its own identity, the well-known ones are read off the realm's `Symbol`, `typeof` answers "symbol", a Symbol
// is its own property key, an implicit conversion to a string or a number is the TypeError, and an object's protocol
// property dispatches conversion or aborts for a protocol the realm does not honour. Each compile takes
// seconds, so the sub-checks are batched. The programs pass Symbols where the lib's signatures admit none, so they
// compile as the test262 runner compiles a script: without semantic diagnostics.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "Symbol(description): identity, typeof, description, toString, valueOf and String()",
  async () =>
    agreesWithNode(
      `var a = Symbol("x"), b = Symbol("x"), none = Symbol(), empty = Symbol(""), undef = Symbol(undefined);
var out = [
  typeof a, a === a, a === b, a == b, a !== b,
  a.toString(), none.toString(), empty.toString(), String(a), String(none),
  a.description, none.description === undefined, empty.description === "", undef.description === undefined,
  a.valueOf() === a, Symbol(7).description, Symbol(null).description, Symbol.length, Symbol.name,
  Object.prototype.toString.call(a), !a, a ? 1 : 2,
].join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "well-known symbols are the realm's interned ones, described by their name",
  async () =>
    agreesWithNode(
      `var it = Symbol.iterator;
var out = [
  typeof Symbol.iterator, it === Symbol.iterator, Symbol.iterator === Symbol.toPrimitive,
  Symbol.iterator.toString(), String(Symbol.toStringTag), Symbol.hasInstance.description,
  Symbol.unscopables.description, Symbol.species.description, Symbol.isConcatSpreadable.toString(),
].join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a Symbol is its own property key: read, write, delete, and no string key of its description",
  async () =>
    agreesWithNode(
      `var k = Symbol("k"), other = Symbol("k"), o = { k: "name" };
o[k] = 1;
o[Symbol.toStringTag] = "T";
var keys = "";
for (var p in o) keys += p;
var before = [o[k], o[other], o.k, o["Symbol(k)"], o[Symbol.toStringTag], keys].join(",");
var deleted = delete o[k];
var out = before + "|" + deleted + "," + o[k] + "," + Object.keys(o).join("");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "an implicit conversion of a Symbol is a TypeError; new Symbol is one too",
  async () =>
    agreesWithNode(
      `var s = Symbol("s");
function thrown(f) { try { f(); return "none"; } catch (e) { return e instanceof TypeError ? e.message : "other"; } }
var out = [
  thrown(function () { return "" + s; }),
  thrown(function () { return s + ""; }),
  thrown(function () { return \`\${s}\`; }),
  thrown(function () { return +s; }),
  thrown(function () { return s + 1; }),
  thrown(function () { return s * 2; }),
  thrown(function () { return s < 1; }),
  thrown(function () { return Symbol(s); }),
  thrown(function () { return new Symbol("n"); }),
  thrown(function () { return Symbol.prototype.toString.call("s"); }),
  thrown(function () { return Symbol.prototype.valueOf.call({}); }),
  thrown(function () { return s == 1 || s == "Symbol(s)" || s == null; }),
].join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "instanceof reads @@hasInstance first: an ordinary function has none of its own",
  async () =>
    agreesWithNode(
      `function F() {} function G() {}
var f = new F(), plain = {}, s = Symbol("s");
function thrown(g) { try { return String(g()); } catch (e) { return e instanceof TypeError ? e.message : "other"; } }
var out = [
  f instanceof F, f instanceof G, s instanceof F, 1 instanceof F, new TypeError("x") instanceof Error,
  thrown(function () { return f instanceof plain; }),
  thrown(function () { return f instanceof s; }),
  thrown(function () { return f instanceof 1; }),
].join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "honours @@toPrimitive and still refuses unsupported protocols",
  async () => {
    await agreesWithNode(
      `var o = { valueOf: function () { return 1; } };
o[Symbol.toPrimitive] = function () { return 2; };
var out = String(o + 1);`,
      true,
      runnerOptions(),
    );
    await abortsAtRunTime(
      `var H = {};
H[Symbol.hasInstance] = function () { return true; };
var is = 1 instanceof H;`,
      runnerOptions(),
      "an object's @@hasInstance, which the realm does not honour",
    );
  },
  SLOW,
);

it(
  "Symbol.prototype.description is the realm's native getter once the program holds the prototype",
  async () => {
    await agreesWithNode(
      `var P = Symbol.prototype, d = Object.getOwnPropertyDescriptor(P, "description"), g = d.get;
var onPrototype;
try { onPrototype = "value:" + P.description; } catch (e) { onPrototype = e instanceof TypeError; }
var out = [
  Symbol("x").description, Symbol().description === undefined, Symbol("").description === "",
  Symbol.iterator.description, onPrototype,
  typeof g, g.name, g.length, d.set === undefined, d.enumerable, d.configurable,
].join("|");`,
      true,
      runnerOptions(),
    );
    await agreesWithNode(
      `var g = Object.getOwnPropertyDescriptor(Symbol.prototype, "description").get;
var out = g.call(Symbol("q"));`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);

it(
  "a family primitive's prototype has its own @@toStringTag, which an heir answers, unless it has a tag of its own",
  async () => {
    await agreesWithNode(
      `function tag(v) { return Object.prototype.toString.call(v); }
var out = [tag(Object.create(BigInt.prototype)), tag(BigInt.prototype), tag({}), tag(BigInt(1))].join("|");`,
      true,
      runnerOptions(),
    );
    await agreesWithNode(
      `function tag(v) { return Object.prototype.toString.call(v); }
var out = [
  BigInt.prototype[Symbol.toStringTag], Symbol.prototype[Symbol.toStringTag],
  tag(Symbol.prototype), tag(BigInt.prototype), tag({}),
].join("|");`,
      true,
      runnerOptions(),
    );
    await agreesWithNode(
      `var s = Symbol(), heir = Object.create(BigInt.prototype);
var out = Object.prototype.toString.call(heir);`,
      true,
      runnerOptions(),
    );
    await agreesWithNode(
      `function tag(v) { return Object.prototype.toString.call(v); }
var heir = Object.create(BigInt.prototype), own = {}; own[Symbol.toStringTag] = "Own";
var number = {}; number[Symbol.toStringTag] = 1;
var out = [tag(heir), tag(own), tag(number), tag(Object.create(own))].join("|");`,
      true,
      runnerOptions(),
    );
    await agreesWithNode(
      `function tag(v) { try { return Object.prototype.toString.call(v); } catch (e) { return "threw " + e; } }
function getter(get) { return Object.defineProperty({ x: 5 }, Symbol.toStringTag, { get: get }); }
var throws = getter(function () { throw "g"; }), number = getter(function () { return 1; });
var self = getter(function () { return "x" + this.x; }), list = [1]; list[Symbol.toStringTag] = "List";
var out = [tag(throws), tag(Object.create(throws)), tag(number), tag(Object.create(number)), tag(self),
  tag(Object.create(self, { x: { value: 6 } })), tag(list)].join("|");`,
      true,
      runnerOptions(),
    );
    await agreesWithNode(
      `var lie = new Proxy({}, { get: function () { return "Lie"; } }), s = Symbol();
var out = Object.prototype.toString.call(lie);`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);

it(
  "ToPropertyKey of a key that may be a Symbol or not: one split for member access, in, hasOwnProperty and hasOwn",
  async () =>
    agreesWithNode(
      `var k = Symbol("k"), o = {}, keys = [k, "a", 1, { toString: function () { return "t"; } }], seen = [];
for (var i = 0; i < keys.length; i++) {
  o[keys[i]] = i;
  seen.push(o[keys[i]], keys[i] in o, Object.prototype.hasOwnProperty.call(o, keys[i]), Object.hasOwn(o, keys[i]));
}
var out = seen.join("|") + Object.keys(o).join(",");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a Symbol the realm cannot answer for is the run-time abort: an unheld own key, a key's Symbol primitive, a species",
  async () => {
    const unheld = (owner: string, name: string) => `the realm does not hold ${owner}[Symbol.${name}]`;
    await abortsAtRunTime(
      `var key = Symbol.unscopables, P = Array.prototype;
var out = typeof Object.getOwnPropertyDescriptor(P, key);`,
      runnerOptions(),
      unheld("%Array.prototype%", "unscopables"),
    );
    await agreesWithNode(`var out = String(Array.prototype.hasOwnProperty(Symbol.iterator));`, true, runnerOptions());
    const keyPrimitive = "ToPropertyKey of an object whose primitive is a Symbol";
    await abortsAtRunTime(
      `var sym = Symbol(), obj = {}, key = { valueOf: function () { return sym; }, toString: null };
obj[sym] = 0;
var out = String(obj.hasOwnProperty(key));`,
      runnerOptions(),
      keyPrimitive,
    );
    await abortsAtRunTime(
      `var sym = Symbol(), obj = {}, key = { toString: function () { return sym; } };
obj[sym] = 7;
var out = String(obj[key]);`,
      runnerOptions(),
      keyPrimitive,
    );
    // (#8441) An array's species is constructed.
    await agreesWithNode(
      `var a = [1, 2], C = {};
a.constructor = C;
C[Symbol.species] = function () { return [9, 9, 9]; };
var out = a.filter(function () { return true; }).join();`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);

it(
  "the guards leave the ordinary answers: own Symbol keys, a key object's string, filter of an array with a Symbol",
  async () =>
    agreesWithNode(
      `var mine = Symbol("mine"), P = Array.prototype, o = { t: 1 }, key = { toString: function () { return "t"; } };
o[Symbol.iterator] = 1;
var a = [1, 2, 3], b = [4, 5], thrown;
b.constructor = {};
try { String({ toString: function () { return mine; } }); thrown = "none"; } catch (e) { thrown = e instanceof TypeError; }
var out = [
  typeof Object.getOwnPropertyDescriptor(P, mine), P.hasOwnProperty(mine), P.hasOwnProperty("concat"),
  o.hasOwnProperty(Symbol.iterator), Object.hasOwn(o, Symbol.unscopables),
  typeof Object.getOwnPropertyDescriptor(o, Symbol.iterator),
  o[key], o.hasOwnProperty(key), key in o, thrown,
  a.filter(function (v) { return v > 1; }).join(), b.filter(function () { return true; }).join(),
].join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
