// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8835 — `==` of two untyped values compares two Numbers in place and leaves every other pair to one shared function.
// The answers are checked against node, the sharing is read from the emitted module.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const SHARED = "__loose_equals";

/** Every value against every other, at one site whose operands can be anything. */
const matrix = (values: string) => `function eq(a, b) { return a == b; }
function ne(a, b) { return a != b; }
var values = [${values}];
var out = "";
for (var i = 0; i < values.length; i++) {
  for (var j = 0; j < values.length; j++) out += eq(values[i], values[j]) ? "1" : "0";
  for (var k = 0; k < values.length; k++) out += ne(values[i], values[k]) ? "1" : "0";
  out += ";";
}`;

async function emitted(source: string) {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return result.wat!;
}

describe("#8835 `==` of untyped values", () => {
  it.each([
    [
      "primitives",
      matrix(`0, -0, 1, 1.5, NaN, Infinity, 1073741824, 4294967296, "", "0", "1", "1.5", " 1 ", "x", "NaN",
  true, false, null, undefined`),
    ],
    [
      "objects, functions, arrays and wrappers beside primitives",
      `var o = {}, p = { valueOf: function () { return 1; } }, q = { toString: function () { return "x"; } };
function f() { return 1; }
${matrix(`o, p, q, f, [], [1], [1, 2], new Number(1), new String("x"), new Boolean(true), 0, 1, "1", "x", "", "1,2",
  "[object Object]", true, false, null, undefined, NaN`)}`,
    ],
    [
      "a conversion runs once, on the object's side alone, and not between two objects or beside a nullish value",
      `var log = "";
function make(name, value) { return { valueOf: function () { log += name; return value; } }; }
function eq(a, b) { return a == b; }
var a = make("a", 1), b = make("b", 1), none = make("n", null);
var out = [eq(a, 1), eq("1", b), eq(a, b), eq(a, a), eq(a, null), eq(undefined, b), eq(none, null), eq(none, 0),
  eq(true, a), log].join();`,
    ],
    [
      "a conversion that throws, and one that answers an object",
      `function eq(a, b) { try { return String(a == b); } catch (e) { return e instanceof TypeError ? "TypeError" : e; } }
var thrown = { valueOf: function () { throw "thrown"; } };
var bad = { valueOf: function () { return {}; }, toString: function () { return {}; } };
var out = [eq(thrown, 1), eq(1, thrown), eq(thrown, thrown), eq(bad, "s"), eq(bad, null)].join();`,
    ],
    [
      "one side known: a number, a string, a Boolean, null",
      `function known(v) { return [v == 1, 1 != v, v == "1", "x" == v, v == true, v == null, undefined != v].join(); }
var out = [known(1), known("1"), known("x"), known(true), known({}), known([1]), known(null), known(undefined),
  known(NaN), known({ valueOf: function () { return 1; } })].join(";");`,
    ],
    [
      "a BigInt beside a number, a string and an object, and Symbols beside anything",
      `function eq(a, b) { return a == b; }
var s = Symbol("s");
var out = [eq(1n, 1n), eq(1n, 2n), eq(1n, null), eq(1n, 1), eq("2", 2n), eq(1.5, 1n), eq({}, 1n),
  eq(s, s), eq(s, Symbol("s")), eq(s, 1), eq("s", s), eq({}, s)].join();`,
    ],
    [
      "a proxy is equal to itself alone",
      `function eq(a, b) { return a == b; }
var target = {}, p = new Proxy(target, {});
var out = [eq(p, p), eq(p, target), eq(target, p), eq(p, null)].join();`,
    ],
    [
      "both sides can only be objects: this, literals, a proxy",
      `var o = { same: function () { return this == this; }, not: function () { return this != this; },
  other: function (p) { return this == p; } };
var a = new Proxy({}, {}), b = {}, c = [];
function local() { var p = new Proxy({}, {}); return p == p; }
var out = [o.same(), o.not(), o.other(o), o.other({}), o.other(1), a == a, a != a, a == b, b == b, b == c, {} == {},
  local()].join();`,
    ],
  ])("%s", async (_, source) => agreesWithNode(source, freshRealmOut(source)), SLOW);

  it(
    "aborts by the name of the comparison where a proxy would be converted",
    async () => {
      const source = `function eq(a, b) { return a == b; }\nvar out = eq(new Proxy({}, {}), 1);`;
      await abortsAtRunTime(source, runnerOptions(), "dyn.eq of a Proxy", freshRealmOut);
    },
    SLOW,
  );

  it(
    "stays the identity in place where both sides can only be objects",
    async () => {
      const wat = await emitted(`var o = { m: function () { return this == this; } };
if (!o.m()) throw 1;`);
      expect(watFunctionNames(wat).filter((name) => /^(__loose_equals|__to_primitive)/.test(name))).toEqual([]);
    },
    SLOW,
  );

  it(
    "is one function of the program; a comparison with null or undefined calls none",
    async () => {
      const wat = await emitted(`function first(a, b) { return a == b; }
function second(a, b) { return a != b; }
function nullish(a) { return a == null || undefined == a; }
if (!first(1, "1") || first({}, 1) || !second({}, 1) || second("1", 1) || !nullish(null) || nullish(1)) throw 1;`);
      expect(watFunctionNames(wat).filter((name) => name === SHARED)).toEqual([SHARED]);
      const calls = (name: string) => watCallTargets(wat, watFunction(wat, name)).filter((target) => target === SHARED);
      expect(calls("first")).toHaveLength(1);
      expect(calls("second")).toHaveLength(1);
      expect(calls("nullish")).toEqual([]);
    },
    SLOW,
  );
});
