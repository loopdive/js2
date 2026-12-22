// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8368 — an async function's [[Prototype]] is %AsyncFunction.prototype% (§27.10.3), whose `constructor` is
// %AsyncFunction%. Each program prints as node does.
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(program), SLOW);

agrees(
  "Object.prototype.toString tells the four kinds of function apart",
  `[async function () {}, async () => 1, function* () {}, async function* () {}, function () {}].forEach(function (f) {
  print(Object.prototype.toString.call(f)); });`,
);

agrees(
  "the prototype and its constructor",
  `var f = async function () {}; var P = Object.getPrototypeOf(f); var A = f.constructor;
print(P === Function.prototype); print(Object.getPrototypeOf(P) === Function.prototype); print(typeof P); print("foo" in P);
print(A === Function); print(A.name + A.length); print(Object.getPrototypeOf(A) === Function); print(A.prototype === P);
print(f instanceof Function); print(f instanceof A); print((function () {}) instanceof A);`,
);

agrees(
  "@@toStringTag read by its symbol",
  `var f = async function () {}; print(f[Symbol.toStringTag]); var g = async () => 1; print(g[Symbol.toStringTag]);`,
);

agrees(
  "arrows and methods inherit it too, and call, apply and bind still work",
  `class C { async m() {} static async s() {} } var o = { async x() {} }; var P = Object.getPrototypeOf(async () => {});
print([C.prototype.m, C.s, o.x].every(function (f) { return Object.getPrototypeOf(f) === P; }));
var f = async function (a) { print(this.k + a); };
f.call({ k: 1 }, 2); f.apply({ k: 2 }, [3]); f.bind({ k: 5 })(5); print(f.length + f.name);`,
);
