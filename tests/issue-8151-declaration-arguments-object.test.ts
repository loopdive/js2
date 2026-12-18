// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8151 — on the Prepared path a function declaration whose `arguments` use no entry frame serves (the object itself:
// returned, stored, `callee`, a `length` write, a property of it beyond its indices) builds its own arguments object
// at entry, as a function expression does: mapped onto its formals in sloppy code with a simple parameter list,
// unmapped otherwise, with `callee` its function object (strict: the %ThrowTypeError% accessor). A top-level
// declaration's function object is its home's; a nested declaration's is its closure. Each compile takes seconds, so
// the sub-checks are batched. (`typeof arguments` and a direct call of such a declaration were #7562's refusals.)
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it(
  "a top-level declaration's object: identity, callee, extras, length writes, deletes and enumeration",
  async () =>
    agreesWithNode(
      `
function ret() { return arguments; }
function me() { return arguments.callee === me; }
function len() { arguments.length = "x"; return arguments.length; }
function beyond() { arguments[5] = 1; arguments[1]++; return arguments.length + ":" + arguments[5] + ":" + arguments[1]; }
function keys() { var k = ""; for (var p in arguments) k += p; return k; }
function own() { delete arguments[0]; return arguments.hasOwnProperty("0") + ":" + arguments.hasOwnProperty("1"); }
function proto() { return Object.getPrototypeOf(arguments) === Object.prototype && arguments.constructor === Object; }
var a = ret(1, 2, 3);
var out = a.length + ":" + a[2] + "|" + me() + "|" + len() + "|" + beyond(1, 2) + "|" + keys(7, 8, 9);
out += "|" + own(1, 2) + "|" + proto() + "|" + (ret() !== ret()) + "|" + Object.prototype.toString.call(ret());
function kind(a) { return typeof arguments; }
out += "|" + kind(1) + "|" + ret(1, 2)[1];
var g = ret;
out += "|" + g(4, 5, 6, 7).length + "|" + new (function F() { this.n = arguments.length; })(1, 2).n;
`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "sloppy simple formals are mapped, strict and non-simple lists are not, and strict callee throws",
  async () =>
    agreesWithNode(
      `
function mapped(a, b) { a = 5; arguments[1] = 6; return arguments[0] + ":" + b + ":" + arguments.length; }
function unmapped(a) { "use strict"; a = 5; return arguments[0]; }
function strictCallee() { "use strict"; try { return arguments.callee; } catch (e) { return e instanceof TypeError; } }
function described() {
  "use strict";
  var d = Object.getOwnPropertyDescriptor(arguments, "callee");
  return d.configurable + ":" + d.enumerable + ":" + (d.get === d.set);
}
function defined(a) { Object.defineProperty(arguments, "0", { value: 3 }); return a; }
var out = mapped(1, 2) + "|" + mapped(1) + "|" + unmapped(1) + "|" + strictCallee() + "|" + described() + "|" + defined(1);
`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a nested declaration builds its own object, independent of its caller's",
  async () =>
    agreesWithNode(
      `
function outer(x) {
  function inner() { return arguments[0] + ":" + arguments.length + ":" + (arguments.callee === inner); }
  return inner;
}
function rec(n) { var args = arguments; if (n > 0) rec(n - 1, "extra"); return args[0] + ":" + args.length; }
function o(a) { var i = 0; function inner() { var j = 0; return arguments[j]; } return "" + arguments[i] + inner(7, 8); }
function p(a) { function inner() { return arguments[0]; } return "" + arguments[1] + inner(7); }
var out = outer()(1, 2) + "|" + rec(2) + "|" + rec(1, 2, 3) + "|" + o(1, 2) + "|" + p(1, 2);
`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
