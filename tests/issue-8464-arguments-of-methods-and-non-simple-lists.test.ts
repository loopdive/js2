// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8464 — the arguments object on the Prepared path of a function whose parameter list is not simple (its indices are
// not mapped to the formals, §10.2.11 step 22) and of an object literal's method or accessor (mapped in sloppy code).
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

it(
  "leaves the indices of a default's, a pattern's and a rest element's list unmapped",
  async () =>
    agrees(`var r = [];
function d(a, b = 1) { a = 5; var x = arguments; x[1] = 6; return x[0] + "/" + b + "/" + x.length; }
r.push(d(1, 2, 3), d());
var p = function ({ a }, [b], ...c) { var x = arguments; a = 0; b = 0; c[0] = 0; return x[0].a + "/" + x[1][0] + "/" + x[2]; };
r.push(p({ a: 1 }, [2], 3));
function o(a = arguments) { return a.length; }
r.push(o(), o(undefined, 1));
function len(x) { return x.length; }
function g(a = len(arguments), b) { return a; }
r.push(g(), g(undefined, 1));
function v(a = arguments.length) { var arguments = 7; return a + "/" + arguments; }
r.push(v(), v(undefined, 2));
function t(a = 1) { var x = arguments; try { return typeof x.callee; } catch (e) { return e instanceof TypeError; } }
r.push(t());
var F = function (a = 1) { var x = arguments; this.n = x.length; };
r.push(new F(1, 2).n);
var out = r.join();`),
  SLOW,
);

it(
  "gives a method and an accessor of an object literal their count, their elements and their object",
  async () =>
    agrees(`var r = [], k = "z";
var o = {
  count(a) { return arguments.length; },
  at(a, i) { return arguments[i] + "/" + arguments[0]; },
  [k](a) { return Array.prototype.join.call(arguments, "/"); },
  mapped(a, b) { var x = arguments; a = 5; x[1] = 6; return x[0] + "/" + b + "/" + x.length; },
  strict(a) { "use strict"; var x = arguments; a = 5; return x[0]; },
  callee() { var x = arguments; return x.callee === o.callee; },
  outer() { o.count(1, 2, 3, 4); return arguments.length; },
  again(n) { return n === 0 ? arguments.length : o.again(n - 1, 1, 2) + arguments.length; },
  keep() { return arguments; },
  get g() { return arguments.length; },
  set g(v) { r.push(arguments.length + "/" + arguments[0]); },
};
r.push(o.count(), o.count(1, 2, 3), o.at(7, 0), o.at(7, 2, 9), o.z(), o.z(1, 2));
r.push(o.mapped(1, 2), o.mapped(1), o.mapped(), o.strict(1), o.callee(), o.outer(1), o.again(2));
r.push(o.keep(1, 2)[1], o.keep() === o.keep(), o.g, o.count.call(null, 1, 2), o.count.apply(null, [1]));
o.g = 6;
var out = r.join();`),
  SLOW,
);
