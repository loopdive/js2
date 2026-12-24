// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8663 — on the Prepared path a constructor of the realm the source reads as a value answers a call and a `new`
// through that value. Each program computes `out`; node evaluates the same source for the answer.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const ABORT = "__js_value_unsupported_at";
const ID = `function id(x) { return x; }
function thrown(f) { try { f(); return "none"; } catch (e) { return e.name; } }
`;

it.each([
  [
    "Array takes every argument of the call, one number as a length",
    `var A = Array;
var out = [A(3).length, A("x")[0], A().length, A(undefined).length, id(Array).call(undefined, 3).length,
  id(Array).apply(null, [1, 2, 3, 4, 5]).join("-"), Array.call(undefined, 2).length, [5, 6].map(Array)[1].join("-"),
  new (id(Array))(1, 2).join("-"), new (id(Array))(4).length, thrown(function () { A(-1); }),
  thrown(function () { A(1.5); })].join();`,
  ],
  [
    "the Error constructors",
    `var all = [Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError], names = [];
for (var i = 0; i < all.length; i++) names.push(String(new all[i]("n")) + String(all[i].call(null, "c")));
var out = names.join() + id(Error)("m", { cause: 4 }).cause + id(AggregateError)(new Set([1, 2]), "a").errors.length;`,
  ],
  [
    "RegExp, whose call answers a RegExp of its own",
    `var r = /b/g;
var out = [id(RegExp)("a", "g").flags, id(RegExp)(r) === r, new (id(RegExp))(r) === r, id(RegExp)().source].join();`,
  ],
  [
    "the collections, also of a collection only a value made",
    `var M = id(Map), S = id(Set);
var out = [new M(new M([[1, 2]])).get(1), new S(new S([4, 5])).size, new (id(WeakMap))().constructor.name,
  new (id(WeakSet))().constructor.name].join();`,
  ],
  [
    "Date, ArrayBuffer and DataView by `new`",
    `var B = id(ArrayBuffer);
var out = [new (id(Date))(5).getTime(), new B(8).byteLength, new (id(DataView))(new B(3)).byteLength].join();`,
  ],
  [
    "a call without `new` is a TypeError where the constructor needs one",
    `var need = [Map, Set, WeakMap, WeakSet, Promise, ArrayBuffer, DataView], names = [];
for (var i = 0; i < need.length; i++) names.push(thrown(function () { need[i](function () {}); }));
var out = names.join();`,
  ],
  [
    "a table of constructors of several families",
    `var table = [Array, Object, String, RegExp], kinds = [];
for (var i = 0; i < table.length; i++) kinds.push(typeof table[i]() + typeof new table[i]());
var holder = { C: Array };
var out = kinds.join() + holder.C(2).length + new holder.C(1, 2).length;`,
  ],
])("%s", async (_name, source) => agreesWithNode(ID + source, false, runnerOptions()), SLOW);

it(
  "a RegExp is constructed through a value in a program that names `Symbol`",
  async () =>
    agreesWithNode(
      ID +
        `var match = Symbol.match; var out = typeof id(RegExp) + id(TypeError)("m").message + new (id(RegExp))("a").test("ba");`,
      false,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a constructor whose construction the program refuses is a value, and its construction the named abort: TypeError in a program with its own `Symbol` binding",
  async () => {
    const held = `${ID}function own(Symbol) { return Symbol; } var out = own(typeof id(TypeError));`;
    await agreesWithNode(held, false, runnerOptions());
    expect(await abortsAtRunTime(`${held}id(TypeError)("m");`, runnerOptions())).toBe(ABORT);
  },
  SLOW,
);

it(
  "an error's `cause` is read once, a Proxy's and a function's too, and an inherited one",
  async () =>
    agreesWithNode(
      `var log = [];
var proxy = new Proxy({ cause: 1 }, {
  has: function (t, k) { log.push("has " + k); return k in t; },
  get: function (t, k) { log.push("get " + k); return t[k]; },
});
var f = function () {};
f.cause = 2;
var out = [new Error("m", proxy).cause, log.join("-"), new Error("m", f).cause,
  new Error("m", Object.create({ cause: 7 })).cause, "cause" in new Error("m", {}), "cause" in new Error("m", Error)].join();`,
      false,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "Date without `new` answers the frozen clock's string (#8297) and ignores its arguments",
  async () => {
    const source = (check: string) => `${ID}var s = id(Date)(5); if (!(${check})) throw 1; var out = "ran";`;
    await agreesWithNode(source(`typeof s === "string"`), false, runnerOptions());
    await agreesWithNode(source(`id(Date)(2000, 1) === new Date().toString()`), false, runnerOptions());
  },
  SLOW,
);
