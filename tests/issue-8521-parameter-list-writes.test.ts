// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8521 — a parameter's initializer that writes another parameter (§10.2.11 step 26: the formals bind left to right, and
// the write lands in the parameter's own binding). Each program prints as node does; a parameter a closure shares is
// refused by name (tests/issue-8490.test.ts).
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, () => printsAsNode(program), SLOW);

agrees(
  "each form of the write, in function expressions",
  `print((function (p, a = (p = 5)) { return p + a; })(1));
print((function (p, a = p++) { return p + ":" + a; })(1));
print((function (p, a = (p = p + 1, p = p * 2)) { return p + ":" + a; })(1));
print((function (p, a = (p = "s")) { return p + a; })(1));
print((function (p, a = (p = undefined)) { return String(p) + a; })(1));
print((function (p, q, a = ([p, q] = [7, 8])) { return p + ":" + q + ":" + a.length; })(1, 2));
print((function (p, a = ({ x: p } = { x: 9 })) { return p + ":" + a.x; })(1));`,
);

agrees(
  "the operators that main has added since, and a rest parameter",
  `print((function (p, a = (p **= 2)) { return p + a; })(3));
print((function (p, a = (p ??= 5)) { return p + a; })(undefined));
print((function (p, a = (p &&= 5), b = (p ||= 7)) { return p + ":" + a + ":" + b; })(0));
print((function (p, a = (p = 5), ...r) { return p + a + r.length; })(1, undefined, 3));`,
);

agrees(
  "a supplied argument skips the write, and a later parameter reads it",
  `function f(a = 1, b = (a = 2), c = (b = a + 1)) { return a + ":" + b + ":" + c; }
print(f() + "|" + f(9) + "|" + f(9, 9) + "|" + f(9, 9, 9));
var p = 100;
function g(q, a = (p = 5)) { return q + a; }
print(g(1) + ":" + p);`,
);

agrees(
  "each kind of function",
  `print(((p, a = (p = 5)) => p + a)(1));
var o = { m(p, a = (p += 5)) { return p + a; } };
print(o.m(1) + ":" + o.m(1, 2));
class C { constructor(p, a = (p = 5)) { this.v = p + a; } m(p, a = (p = 5)) { return p + a; } static s(p, a = p--) { return p + ":" + a; } }
print(new C(1).v + ":" + new C(1).m(1) + ":" + C.s(1));
function* g(p, a = (p = 5)) { yield p; yield a; }
const it = g(1);
print(it.next().value + ":" + it.next().value);`,
);

agrees(
  "a write in a pattern, in a computed key, and of a pattern's name",
  `function f(p, { [p++]: c }) { return p + c; }
print(f(1, { 1: "x" }));
function g(p, b = { [(p = 7)]() { return 1; } }) { return p + Object.keys(b).join(); }
print(g(1));
function h(p, [a = (p = 5)] = []) { return p + a; }
print(h(1) + ":" + h(1, [2]));
function k({ x }, a = (x = 5)) { return x + a; }
print(k({ x: 1 }));`,
);

agrees(
  "the body's own names, its writes and its arguments object",
  `function f(p, a = (p = 5)) { var p; return p + a; }
print(f(1));
function g(p, a = (p = 5)) { p = p + 1; let q = p; q++; return p + ":" + a + ":" + q; }
print(g(1) + "|" + g(1, 1));
function h(p, a = (p = 5)) { return arguments[0] + ":" + p + ":" + arguments.length; }
print(h(1));
function k(p, b = (p) => { p = 5; return p; }) { return p + ":" + b(2); }
print(k(1));`,
);

it("a closure of the list that writes the parameter is refused by name", async () => {
  const aborts = await abortBodies("function f(p, b = () => { p = 5; }) { b(); return p; }", runnerOptions());
  expect(aborts.join()).toContain('closure mutable capture "p"');
});
