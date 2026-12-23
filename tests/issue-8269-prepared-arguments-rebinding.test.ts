// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8269 — on the Prepared path a function's own `arguments` binding may be deleted (`delete arguments` answers false
// and keeps the object), redeclared by a `var` (the binding the entry made: `typeof arguments` before it is "object",
// only an initializer replaces the value) or assigned. And an element read of any receiver that lowers to the dynamic
// carrier (a direct call of a function returning `arguments`, a closure called through a dynamic binding, a member
// of a dynamic value) compares with `undefined` past its end. Each compile takes seconds, so the checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it(
  "`delete arguments` answers false and keeps the object, also for an over-arity call",
  () =>
    agreesWithNode(
      `
function delThenRead() { delete arguments; return typeof arguments + ":" + arguments.length; }
function delParenthesized(a) { var r = delete (arguments); return r + ":" + arguments[0]; }
var out = delThenRead("A", "B", 1, 2) + "|" + delParenthesized(7, 8);
`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "`var arguments` names the entry's binding, and `=` or an initializer replaces the object",
  () =>
    agreesWithNode(
      `
function before() { return typeof arguments; var arguments = 1; }
function replaced() { var arguments = "x"; return arguments; }
function redeclared(a) { var arguments; return arguments[0] + ":" + arguments.length; }
function assigned(a) { var seen = arguments.length; arguments = [9]; return seen + ":" + arguments[0] + ":" + a; }
function nested() { var r = typeof arguments; if (r) { var arguments = 5; } return r + ":" + arguments; }
function mapped(a) { arguments[0] = 3; var arguments = {}; return a + ":" + typeof arguments[0]; }
var closure = function () { arguments = 4; return arguments; };
var out = before(1) + "|" + replaced(1, 2, 3) + "|" + redeclared(1, 2) + "|" + assigned(1, 2) + "|" + nested();
out += "|" + mapped(1) + "|" + closure(1, 2);
`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "an element of a carrier receiver compares with undefined past its end",
  () =>
    agreesWithNode(
      `
function ret() { return arguments; }
function formals(x, y) { return arguments; }
var expression = function (x) { return arguments; };
var o = { a: [1] };
var out = (ret()[0] === undefined) + ":" + (ret(1)[0] !== undefined) + ":" + (formals()[1] === undefined);
out += "|" + (expression(1, 2, 3)[3] === undefined) + ":" + (expression(1)[0] !== undefined);
out += "|" + (o.a[1] === undefined) + ":" + (o.a[0] === undefined);
`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "any other write of the binding still keeps the entry from building the object",
  async () =>
    expect(
      await abortBodies(
        `
function compound() { arguments += 1; return arguments; }
function update() { arguments++; return arguments; }
var out = compound() + ":" + update();
`,
        runnerOptions(),
      ),
    ).toEqual([
      "compound: ir/from-ast: arguments object beyond arguments.length (compound)",
      "update: ir/from-ast: arguments object beyond arguments.length (update)",
    ]),
  SLOW,
);

it(
  "(#8691) a parenthesized `=` rebinds as a bare one does",
  () =>
    agreesWithNode(
      `function f() { (arguments) = 1; return arguments; } var out = f() + ":" + f(2);`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
