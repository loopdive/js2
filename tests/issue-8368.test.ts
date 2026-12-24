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
  "a declaration has it too, bound or not, and a constructor's parent is held",
  `async function f(a = 1) { return a; } var P = Object.getPrototypeOf(async () => 1);
print(Object.getPrototypeOf(f) === P); print(Object.prototype.toString.call(f)); print(Object.getPrototypeOf(f.bind(null)) === P);
print(Object.getPrototypeOf(f).constructor.name); print(f instanceof f.constructor); f().then(print);`,
);

agrees(
  "the link to the prototype keeps the function's source text",
  `async function f(a) { return a; } async function* g() {} var h = async () => 1; print(String(f)); print(f.toString().length);
print(h + ""); print(String(g)); print(String(function () { return 1; }));`,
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

// §10.4.1.3 BoundFunctionCreate: a bound function's [[Prototype]] is its target's, whatever function that is.
agrees(
  "a bound function has its target's prototype and tag",
  `function check(f) { var b = f.bind(null), twice = b.bind(null); var P = Object.getPrototypeOf(f);
  print(Object.getPrototypeOf(b) === P); print(Object.getPrototypeOf(twice) === P); print(P === Function.prototype);
  print(Object.prototype.toString.call(b)); print(b instanceof Function); }
class C { async m() {} static async s() {} static *g() {} }
[async function () {}, async () => 1, function* () {}, async function* () {}, function () {}, C, C.prototype.m, C.s, C.g,
  { async m() {} }.m].forEach(check);`,
);

for (const fn of ["async function () {}", "function* () {}", "async function* () {}", "function () {}"])
  agrees(
    `a bound function has its target's constructor: ${fn}`,
    `var f = ${fn}, b = f.bind(null); print(f.constructor === Function); print(b.constructor === f.constructor);
print(b instanceof f.constructor); print(b instanceof Function);`,
  );

agrees(
  "a bound derived class has its parent as prototype, and constructs",
  `class A { constructor(x) { this.x = x; } static s() { return 7; } } class B extends A {}
var b = B.bind(null, 5), c = b.bind(null); print(Object.getPrototypeOf(b) === A); print(Object.getPrototypeOf(c) === A);
print(Object.getPrototypeOf(A.bind(null)) === Function.prototype); print(b.s() + c.s()); print(new b().x);`,
);

agrees(
  "a bound built-in constructor has its target's prototype",
  `var G = Object.getPrototypeOf(function* () {}).constructor;
print(Object.getPrototypeOf(TypeError.bind(null)) === Error); print(Object.getPrototypeOf(Error.bind(null)) === Error);
print(Object.getPrototypeOf(Uint8Array.bind(null)) === Object.getPrototypeOf(Uint8Array));
print(Object.getPrototypeOf(G.bind(null)) === Function);`,
);

// Neither program names an Error constructor.
for (const [how, program] of [
  ["a catch", "try { null.x; } catch (e) { check(e.constructor); }"],
  ["a rejection", "new Promise(function () { null.x; }).then(null, function (e) { check(e.constructor); });"],
] as const)
  agrees(
    `a bound Error constructor reached through ${how} has its target's prototype`,
    `function check(T) { print(Object.getPrototypeOf(T.bind(null)) === Object.getPrototypeOf(T)); print(T.name); } ${program}`,
  );

agrees(
  "a bound async function keeps its own properties and its call",
  `var o = { k: 4, async m(x, y) { return this.k + x; } }; var b = o.m.bind(o, 2);
print(Object.prototype.hasOwnProperty.call(b, "prototype")); print(b.length); print(b.name); print(delete b.name);
print(b.name === ""); try { new b(); } catch (e) { print(e instanceof TypeError); } b().then(print);`,
);
