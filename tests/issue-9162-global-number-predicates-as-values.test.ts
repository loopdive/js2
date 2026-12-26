// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9162) isNaN and isFinite called through a value, against Node.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#9162 isNaN and isFinite called through a value agree with Node", () => {
  it.each([
    [
      "each kind of argument, as a callback",
      `var values = [NaN, 1, -0, Infinity, -Infinity, "12", "x", "", null, undefined, true, [], [3], {}, { valueOf: function () { return 7; } }];
var out = values.map(isNaN).join() + "|" + values.map(isFinite).join();`,
    ],
    [
      "through a variable, a property and call, with no argument and with a receiver that is not read",
      `var f = isNaN, o = { g: isFinite };
var out = [f("x"), f(), o.g("7"), o.g(), f.call(null, 1), o.g.apply("no", [1]), f.name, f.length].join("|");`,
    ],
    [
      "the errors of ToNumber",
      `function name(f, x) { try { return f(x); } catch (e) { return e.name; } }
var out = [isNaN, isFinite].map(function (f) { return [name(f, Symbol()), name(f, 1n), name(f, { valueOf: function () { throw new RangeError(); } })].join(); }).join("|");`,
    ],
    [
      "beside Number's own, which convert nothing",
      `var fs = [isNaN, Number.isNaN, isFinite, Number.isFinite];
var out = ["x", NaN, "1", 1].map(function (v) { return fs.map(function (f) { return f(v); }).join(); }).join("|");`,
    ],
    [
      "(#9557) a built-in called through a variable, beside a text that names a global function",
      `var define = Object.defineProperty, names = ["parseInt", "isNaN"], o = {};
define(o, "a", { get: function () { return names.length; } });
var out = String(o.a);`,
    ],
  ])("%s", (_name, body) => agrees(body));
});
