// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8491 — a generator declared inside a function on the Prepared path is a function value its function or block makes
// at entry, as a generator expression is where it is evaluated.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const agrees = (what: string, program: string) =>
  it(what, async () => agreesWithNode(program, true, runnerOptions()), SLOW);

agrees(
  "hoisted to its function's entry: its parameters, receiver, `yield*` and return value",
  `var out = "";
function f() {
  out += h(1, 2).next().value + "|";
  function* h(a, b = 5) { yield a; yield* [b, this === undefined || typeof this]; return 3; }
  for (var i = h(4), r = i.next(); !r.done; r = i.next()) out += r.value + ",";
  return out + r.value;
}
out = f();`,
);

agrees(
  "its function object: name, length, prototype, no [[Construct]], one per call of the outer function",
  `var out = "";
function f() { function* h(a, b) {} return h; }
var h = f(), i = h(); out += h.name + h.length + (Object.getPrototypeOf(i) === h.prototype) + (f() === h);
try { new h(); } catch (e) { out += e.name; }`,
);

agrees(
  "in a block, a switch, a method and a class method, whose name no var binding takes",
  `var out = "";
(function () { "use strict"; { function* k() { yield 1; } out += k().next().value; } out += typeof k; })();
(function () { switch (1) { case 1: out += typeof k; function* k() {} } })();
var o = { m() { function* k() { yield 2; } return k().next().value; } }; out += o.m();
class C { m() { function* k() { yield 3; } return k().next().value; } } out += new C().m();`,
);
