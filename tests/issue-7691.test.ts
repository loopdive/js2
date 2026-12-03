// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7691 — acorn's one-off walls on the Prepared path, script form. Each program is reduced from the acorn site and
// checked against node (tests/helpers/prepared-node-agreement.ts): once with node's `out`, once with a wrong one that
// must throw. A run-time abort fails either check.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

// Group A (acorn L268): a closure as an `||` / `&&` operand, taken when the left side is falsy at run time.
it(
  "puts a closure operand of || and && on the carrier",
  () =>
    agrees(`
var isArray = Array.isArray || (function (obj) { return Object.prototype.toString.call(obj) === "[object Array]"; });
var holder = {};
var fallback = holder.isArray || function (obj) { return "fb" + obj.length; };
var both = holder && function () { return "and"; };
var none = holder.missing && function () { return "never"; };
function pick(o) {
  var g = o.f || function (x) { return x * 2; };
  return g(21);
}
var out = isArray([1]) + "|" + isArray({}) + "|" + fallback([1, 2]) + "|" + both() + "|" + none + "|" +
  pick({}) + "|" + pick({ f: function (x) { return x + 1; } });
`),
  300_000,
);

// Group A (acorn L268-L272): a parenthesised function-expression initializer is the same function value as the bare
// one: called, given a property, passed as a value, in a function body and as the right operand of `||`.
it(
  "binds a parenthesised function expression like the bare one",
  () =>
    agrees(`
var f = (function (a) { return a; });
f.tag = "t";
function apply(fn, v) { return fn(v); }
function local() { var g = (function () { return 1; }); return g(); }
var o = {};
var h = o.hasOwn2 || (function (x) { return x + 2; });
var out = f(1) + "|" + f.tag + "|" + apply(f, 2) + "|" + typeof f + "|" + local() + "|" + h(1);
`),
  300_000,
);

// Group B (acorn L5521 skipSpace): a labeled loop with `break label` / `continue label` as the last statement, in a
// declaration and in a method.
it(
  "lowers a labeled loop as a function's last statement",
  () =>
    agrees(`
var input = [], pos = 0, trace = "";
function skipSpace() {
  loop: while (pos < input.length) {
    var ch = input[pos];
    switch (ch) {
      case 32:
        ++pos;
        break;
      case 10:
        ++pos;
        trace += "n";
        continue loop;
      case 47:
        if (input[pos + 1] === 47) {
          while (pos < input.length && input[pos] !== 10) ++pos;
          trace += "c";
          continue loop;
        }
        break loop;
      default:
        break loop;
    }
  }
}
var pp = {};
pp.skip = function () {
  loop: for (;;) {
    switch (input[pos]) {
      case 32:
        ++pos;
        continue loop;
      default:
        trace += "m";
        break loop;
    }
  }
};
var out = "";
input = [32, 32, 47, 47, 99, 10, 32, 120]; pos = 0; skipSpace(); out += pos + trace + "|";
input = [47, 120]; pos = 0; trace = ""; skipSpace(); out += pos + trace + "|";
input = [32, 32, 32]; pos = 0; trace = ""; skipSpace(); out += pos + trace + "|";
input = [32, 32, 121]; pos = 0; trace = ""; pp.skip(); out += pos + trace + "|" + typeof skipSpace() + "|" + typeof pp.skip();
`),
  300_000,
);

// Group D (acorn L2026 parseWithClause, L2611 checkPropClash): element stores on a `{}` local, a raw object written
// into a dynamic local through a chained assignment, and a closure written into a parameter.
// `h` holds its keys first, and the computed keys are numbers: a store of a computed string key the receiver's chain
// lacks is still a run-time abort of the realm (#7486 `UNPINNED_KEY`), whatever the receiver.
it(
  "stores elements on a raw-object local and a raw object or closure into a dynamic local",
  () =>
    agrees(`
function collect(list) {
  var keys = {};
  for (var i = 0; i < list.length; i++) keys[list[i]] = true;
  keys["named"] = 1;
  var has = Object.prototype.hasOwnProperty;
  return (keys["2"] === true) + "," + has.call(keys, "3") + "," + has.call(keys, "4") + "," + keys["named"] + "," + keys["4"];
}
function clash(h, name, kind) {
  var other = h[name];
  if (other) {
    if (other[kind]) return "dup";
  } else {
    other = h[name] = { init: false, get: false };
  }
  other[kind] = true;
  return "ok";
}
var h = { x: undefined, y: undefined };
var r = clash(h, "x", "init") + clash(h, "x", "get") + clash(h, "x", "init") + clash(h, "y", "get");
var keep = function (a) { a = function () { return 1; }; return a; };
var out = collect([2, 3]) + "|" + r + "|" + h.x.init + h.x.get + h.y.init + h.y.get + "|" + typeof keep(0) + keep(0)();
`),
  300_000,
);

// The planner's direct-call fact (`staticFunctionValue`) peels too: the parenthesised program is the bare one's bytes.
it("compiles a parenthesised function-expression initializer to the bare one's binary", async () => {
  const binary = async (initializer: string) =>
    (await compile(`var f = ${initializer}; var out = String(f(1));`, runnerOptions())).binary;
  const bare = await binary("function (a) { return a; }");
  expect(bare.length).toBeGreaterThan(0);
  expect(await binary("((function (a) { return a; }))")).toEqual(bare);
}, 300_000);

// A closure a `var` initializer yields through `||` or an assignment is its function value; a computed key reads a
// `{}` local as it stores into one.
it(
  "initializes a var with a closure-valued expression and reads a raw-object local by a computed key",
  () =>
    agrees(`
var e;
var b = 0 || function () { return 2; };
var r = (e = function () { return 3; });
function table(list) {
  var keys = {};
  keys[0] = "a"; keys[1] = "b";
  var seen = "";
  for (var i = 0; i < list.length; i++) seen += keys[list[i]] + ",";
  return seen + keys[2];
}
var out = b() + "|" + r() + "|" + (r === e) + "|" + table([1, 0]);
`),
  300_000,
);
