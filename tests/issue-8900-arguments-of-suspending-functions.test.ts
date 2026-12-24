// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8900 — the arguments object of an async function and of a generator, and of a function whose arrows name it; and an
// async function or a generator declared in a block, whose name is the block's only (§B.3.2). Each program prints as
// node does, a settled promise with the number of its microtask (`TICKS`).
import { afterEach, it, vi } from "vitest";
import { TICKS, printsAsNode } from "./helpers/prepared-print-agreement.js";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(TICKS + program), SLOW);

agrees(
  "an async function's object outlives its suspension, mapped in sloppy code and unmapped in strict code",
  `async function d(x) { var a = arguments; x = 5; await 0; x++; a[0] += 10; return [a.length, a[0], x, a === arguments, a.callee === d]; }
on("mapped", d(1, 2)); on("none", d());
async function s(x) { "use strict"; var a = arguments; x = 9; await 0; try { a.callee; } catch (e) { return e.name + a[0]; } }
on("strict", s(1));
async function u(x = 7) { var a = arguments; x = 9; await 0; return [a.length, a[0], x]; } on("default", u(undefined, 2));
async function t(x = arguments[1], y = missing) { return x; } on("binds", t(0, 2)); on("throws", t(undefined, 2));
on("expression", (async function (x) { x = 5; await 0; return [].slice.call(arguments).join(); })(1, 2));
on("method", ({ async m(x) { await 0; return Array.from(arguments).join("|"); } }).m(4, 5));
async function r(x) { arguments = 4; await 0; return arguments; } on("rebound", r(3));
print("sync"); ticks(8);`,
);

agrees(
  "a generator's object: iterated, written, deleted, and read at a computed index across a yield",
  `function* g(a, b) { delete arguments[0]; a = 5; yield arguments[0]; for (var v of arguments) yield v; arguments[1]++; yield b; }
print([...g(1, 2)].join());
function* c(a) { for (var i = 0; i < arguments.length; i++) yield arguments[i]; a = 7; yield arguments[0]; } print([...c(1, 2, 3)].join());
var e = function* () { yield* arguments; yield arguments.callee === e; }; print([...e(1, 2)].join());
print([...({ *m(x) { x = 0; yield* arguments; } }).m(1, 2)].join());
async function* q(x) { yield arguments.length; var a = arguments; x = 3; yield a[0] + a[1]; }
var it = q(1, 7); on("1", it.next()); on("2", it.next()); ticks(6);`,
);

agrees(
  "arrows name the object of the function around them",
  `function f(x) { return (() => () => arguments[0] + arguments.length)()(); } print(f(4, 5));
function n(x) { x = 2; return (() => arguments.length)(); } print(n(4, 5, 6)); print(n());
function m(x) { var w = () => { arguments[0] = 9; }, r = () => x; w(); x++; return r() + ":" + arguments[0]; } print(m(4, 5));
function p(x, y = () => arguments[0]) { x = 8; return y(); } print(p(4)); print(p(undefined));
function o(a) { function i() { return arguments.length + "," + (() => arguments[0])(); } return i(5, 6) + ":" + arguments[0]; } print(o(4));
function l() { let arguments = 3; return (() => arguments)(); } print(l(1, 2));
function h(a) { return ((arguments) => arguments)(7) + a; } print(h(1, 2));
async function s(x) { let a = arguments; var i = async (y) => { await 0; x = 10; return [a === arguments, arguments[0] + y]; }; return i(1); }
on("async arrow", s(3));
async function v() { let a = arguments; return async function () { return a === arguments; }; } v().then((w) => on("own", w()));
ticks(8);`,
);

agrees(
  "an async function or a generator of a block is not a var of the script",
  `{ async function a(x) { return x; } on("a", a(3)); function p() { return 1; } async function q() { return p(); } on("q", q()); }
print(typeof a + typeof p + typeof q);
switch (1) { case 1: function* s() { yield* arguments; } print([...s(1, 2)].join()); } print(typeof s);
var g = 3; { print(typeof g); async function g() {} } print(g); ticks(4);`,
);

agrees(
  "a function of a script's block takes its arguments as any other",
  `{ function* z(a) { yield arguments.length; yield arguments[0]; } print([...z(1, 2)].join());
  function y() { return arguments.length + arguments[0]; } print(y(3, 4));
  async function w() { return arguments.length; } on("w", w(1, 2)); }
if (true) { function* v() { yield arguments[1]; } print([...v(1, 2)].join()); }
ticks(4);`,
);

agrees(
  "a body's own var arguments is the binding its frame carries",
  `async function g() { var arguments = 3; await 0; return arguments; } on("g", g());
function* h() { var arguments; yield typeof arguments; arguments = 4; yield arguments; } print([...h()].join());
on("expression", (async function () { var arguments; await 0; return arguments.length; })(1, 2));
ticks(6);`,
);

it(
  "a binding that is written and that an arrow names stops the function",
  () =>
    abortsAtRunTime(
      `function f() { arguments = 3; return (() => arguments)(); } f();`,
      runnerOptions(),
      undefined,
    ).then(() => undefined),
  SLOW,
);
