// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7926 — on the Prepared path a dynamic parameter's default (§10.2.11 step 26) runs in the body's entry exactly when
// its argument is undefined, for declarations, function expressions, arrows and object methods. The first default is
// the function's `length`; a non-simple list's arguments object is unmapped. A default that reads its own or a later
// parameter (its TDZ), or a binding pattern's default, is refused by name. Each compile takes seconds, so the
// sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it(
  "a default runs only for an undefined argument, in order, and reads earlier parameters and this",
  async () =>
    agreesWithNode(`var log = "";
function tick(v) { log += v; return v; }
function decl(a, b = tick({ n: a + 1 }), c = tick("c")) { return a + ":" + typeof b + ":" + (b.n === undefined ? b : b.n) + ":" + c; }
var expr = function (a = tick("e")) { return a; };
var arrow = (a, b = a * 2) => a + b;
var obj = { k: 7, m(a = this.k) { return a; } };
var out = decl(1) + "|" + decl(1, undefined, "x") + "|" + decl(1, 5) + "|" + expr() + expr(null) + expr(0);
function local() { var c = function (a = 3, b) { return a + ":" + b; }; return c() + "," + c(undefined, 1) + "," + c(2); }
out += "|" + arrow(3) + "|" + arrow(3, 1) + "|" + obj.m() + obj.m(2) + "|" + local() + "|" + log;`),
  SLOW,
);

it(
  "length counts the parameters before the first default, and a defaulted list's arguments object is unmapped",
  async () =>
    agreesWithNode(`function f(a, b = 1, c) { return a; }
var g = function (a = 1, b) { return b; };
var h = (a, b, c = 0) => a;
function r(a = 0, b) { a = 5; return arguments.length + ":" + arguments[0] + ":" + a; }
var out = f.length + "," + g.length + "," + h.length + "," + r() + "," + r(undefined) + "," + r(4, 6);`),
  SLOW,
);

it(
  "a default that reads its own or a later parameter, or a binding pattern's default, is refused by name",
  async () => {
    expect(await refusal(`function f(a = b, b) { return a; } var out = f();`)).toContain(
      "ir/from-ast: a default reads a parameter in its TDZ (f)",
    );
    expect(await refusal(`function g({ a } = { a: 1 }) { return a; } var out = g();`)).toContain(
      "ir/from-ast: a binding pattern parameter has a default (g)",
    );
  },
  SLOW,
);
