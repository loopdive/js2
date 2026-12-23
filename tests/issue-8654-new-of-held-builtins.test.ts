// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8654 — a realm constructor read as a value is constructed and called through that value on the Prepared path: the
// keyed collections, RegExp, Promise, Array, the Errors, Date, the buffers and Proxy, as String was before (#8142).
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 300_000;
/** `withWrong` once: these programs hold many built-ins, so each compile is slow. */
const agrees = (body: string, withWrong = false) => agreesWithNode(body, withWrong, runnerOptions(), freshRealmOut);

describe("#8654 `new` of a value holding a realm constructor", () => {
  it(
    "constructs the keyed collections, with and without entries, from the program's first statement on",
    () =>
      agrees(
        `var M = Map, first = new M([[1, 2]]);
var make = function (u) { return new u(); }, from = function (u, a) { return new u(a); }, key = {};
var out = [first.get(1), make(Map).size, make(Set).size, from(Map, [[1, 2], [3, 4]]).get(3), from(Map, null).size,
  from(Set, [1, 2, 2]).size, from(Set, new Set([5])).has(5), from(Map, new Map([[1, 7]])).get(1),
  from(WeakMap, [[key, 3]]).get(key), from(WeakSet, [key]).has(key), make(Map) instanceof Map,
  Object.getPrototypeOf(make(Set)) === Set.prototype].join("|");
try { from(Map, [1]); } catch (e) { out += "|" + (e instanceof TypeError); }
try { from(Set, 1); } catch (e) { out += "|" + (e instanceof TypeError); }
var add = Set.prototype.add, added = 0;
Set.prototype.add = function (v) { added++; return add.call(this, v); };
from(Set, [1, 2]);
out += "|" + added;`,
        true,
      ),
    SLOW,
  );

  it(
    "passes every argument to Array, Date, RegExp, Promise and the Errors",
    () =>
      agrees(`var one = function (u, a) { return new u(a); }, two = function (u, a, b) { return new u(a, b); };
var many = function (u) { return new u(1, 2, 3, 4, 5, 6); }, ran = 0;
one(Promise, function (resolve, reject) { ran = typeof resolve + typeof reject; });
var r = two(RegExp, "a+", "i"), e = two(TypeError, "m", { cause: 4 }), g = two(AggregateError, [1, 2], "n");
var nan = one(Date, undefined).getTime();
var out = [one(Array, 3).length, one(Array, "x")[0], two(Array, 7, 8)[1], many(Array).join(), one(Array, undefined).length,
  one(Date, 5).getTime(), one(Date, one(Date, 9)).getTime(), nan !== nan,
  many(Date).getTime() - new Date(1, 2, 3, 4, 5, 6).getTime(), r.test("xAAy"), r.flags, ran, e.message, e.cause,
  e instanceof TypeError, g.errors.length, g.message, one(Error, undefined).hasOwnProperty("message")].join("|");
try { one(Array, -1); } catch (x) { out += "|" + (x instanceof RangeError); }
try { one(Promise); } catch (x) { out += "|" + (x instanceof TypeError); }
try { one(RegExp, "("); } catch (x) { out += "|" + (x instanceof SyntaxError); }`),
    SLOW,
  );

  it(
    "constructs a buffer, a view and a proxy, and leaves the other callees as they were",
    () =>
      agrees(`var one = function (u, a) { return new u(a); }, two = function (u, a, b) { return new u(a, b); };
function F(a) { this.a = a; }
var b = one(ArrayBuffer, 8), o = {}, all = [Map, Error, Array];
var out = [b.byteLength, one(DataView, b).byteLength, two(Proxy, { x: 3 }, {}).x, one(F, 4).a, one(String, "ab").length,
  one(Object, o) === o, typeof one(Number, 4)].join("|");
[1, null, undefined, "x", {}, () => 1, Math.max, Array.isArray, Symbol].forEach(function (u) {
  try { one(u, 1); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
});`),
    SLOW,
  );
});

describe("#8654 a call without `new`, and Reflect.construct", () => {
  it(
    "calls: a TypeError where the constructor needs `new`, a value from Error, Array and RegExp",
    () =>
      agrees(`var call = function (u, a) { return u(a); }, none = function (u) { return u(); }, re = /a/;
var many = function (u) { return u(1, undefined, 3, 4, 5); }, T = { E: Error, A: Array, M: Map };
var out = [call(RangeError, "z") instanceof RangeError, call(RangeError, "z").message, none(Error).message, none(Array).length,
  call(Array, 3).length, many(Array).length, 1 in many(Array), many(Array)[4], call(RegExp, "b").test("abc"),
  call(RegExp, re) === re, ["a", "b"].map(Error)[1].message, T.E("ab").message, T.A(1, 2, 3).length,
  Array.apply(null, [1, 2, 3, 4]).length].join("|");
[Map, Set, WeakMap, WeakSet, Promise, ArrayBuffer, DataView, Proxy].forEach(function (u) {
  try { call(u, []); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
});
try { T.M(); } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );

  it(
    "constructs a held constructor over Reflect.construct's list, a bound one's too",
    () =>
      agrees(`var make = function (u, a) { return Reflect.construct(u, a); };
var out = [make(Map, [[[1, 2]]]).get(1), make(Array, [1, 2, 3]).length, make(Array, [4]).length, make(Array, []).length,
  make(Date, [7]).getTime(), make(Error, ["m", { cause: 3 }]).cause, make(String, ["abc"]).length,
  make(Map.bind(null, [[1, 3]]), []).get(1)].join("|");
[1, {}, () => 1, Math.max].forEach(function (u) {
  try { make(u, []); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
});
try { make(Map, 1); } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );
});

describe("#8654 what stays an abort by name", () => {
  it.each([
    [
      "a RegExp of an unknown pattern where the program names Symbol",
      `var s = Symbol("q"), make = function (u, a) { return new u(a); }; make(RegExp, "a");`,
      "RegExp through a value: dynamic operation RegExp construction with a possible Symbol.match override has no Prepared intrinsic",
    ],
    [
      "Date without new",
      `var call = function (u, a) { return u(a); }; call(Date, 3);`,
      "Date called as a function needs Date.prototype.toString",
    ],
    [
      "another newTarget",
      `var make = function (u, a, n) { return Reflect.construct(u, a, n); }; make(Map, [], function () {});`,
      "Reflect.construct of a built-in target",
    ],
    ["a bound constructor", `var B = Map.bind(null), f = function () {}; new B();`, "new on a bound built-in function"],
    [
      "a constructor only `.constructor` reaches",
      `var m = new Map(), f = function (u) { return new u(); }; f(m.constructor);`,
      undefined,
    ],
  ])("%s", (_, body, reason) => abortsAtRunTime(body, runnerOptions(), reason), SLOW);

  it(
    "compiles a program that holds one but has no dispatcher to call it",
    async () => {
      const source = `export function run() { const t = [Map, Set]; return t.length; }`;
      expect((await compileAfterRpc(source, preparedOptions())).success).toBe(true);
    },
    SLOW,
  );
});
