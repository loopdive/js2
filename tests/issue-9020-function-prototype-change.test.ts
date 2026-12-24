// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9020 — Object.setPrototypeOf and Reflect.setPrototypeOf of a source function (Node's util: `Buffer`, `deprecate`,
// `promisify`). The answers agree with node (tests/helpers/prepared-node-agreement.ts).
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const OUTCOME = `function outcome(f) { try { return String(f()); } catch (e) { return e.name; } }
var set = Object.setPrototypeOf, get = Object.getPrototypeOf, out = [];
function check(f) { out.push(outcome(f)); }`;

it.each([
  [
    "a function, a built-in constructor, an object and null as the new prototype",
    `${OUTCOME}
function a() { return 1; } a.own = 7;
function b() { return 2; } b.inherited = 8;
function Buf() {}
check(function () { set(Buf, Uint8Array); return [get(Buf) === Uint8Array, Buf.BYTES_PER_ELEMENT, typeof Buf.from, Buf.name]; });
check(function () { return [set(a, b) === a, a.own, a.inherited, a(), a.length, a.call(null), a instanceof Function, "inherited" in a]; });
check(function () { return set(a, b) === a; });
check(function () { set(a, { x: 5 }); return [a.x, a.inherited, typeof a.call, a.own, Object.keys(a)]; });
check(function () { set(a, null); return [get(a), a(), typeof a.call, a.own]; });
check(function () { set(a, Function.prototype); return [typeof a.call, a.inherited, a.own]; });
check(function () { var f = set((v, w) => v + w, b); return [f(1, 2), f.inherited, f.name]; });
out = out.join("|");`,
  ],
  [
    "a cycle, a fixed function and a value that is no prototype",
    `${OUTCOME}
function a() {} function b() {} function fixed() {}
set(a, b);
check(function () { return set(b, a); });
check(function () { return set(b, b); });
check(function () { return Reflect.setPrototypeOf(b, a); });
Object.preventExtensions(fixed);
check(function () { return set(fixed, b); });
check(function () { return [Reflect.setPrototypeOf(fixed, b), Reflect.setPrototypeOf(fixed, Function.prototype)]; });
check(function () { return set(a, 5); });
out = out.join("|");`,
  ],
  [
    "instanceof, isPrototypeOf and bind follow the changed link",
    `${OUTCOME}
function C() {} function b() {} b.k = 3;
function seen(f) { return [f instanceof Function, f instanceof Object, f instanceof C, b.isPrototypeOf(f),
  Function.prototype.isPrototypeOf(f), Object.prototype.isPrototypeOf(f)].join(); }
function fresh() { return function f() {}; }
check(function () { return seen(fresh()); });
check(function () { return seen(set(fresh(), b)); });
check(function () { return seen(set(fresh(), null)); });
check(function () { return seen(set(fresh(), {})); });
check(function () { return seen(set(fresh(), new C())); });
check(function () { return seen(set(set(fresh(), null), Function.prototype)); });
check(function () { var bound = set(fresh(), b).bind(null); return [get(bound) === b, bound.k]; });
check(function () { return [seen(Map), seen(b.bind(null))]; });
out = out.join("|");`,
  ],
  [
    "an inherited @@species, and the text of a function that changed twice",
    `${OUTCOME}
function F(n) { this.length = n; }
check(function () { set(F, Array); var a = [1, 2]; a.constructor = F; var m = a.map(function (x) { return x + 1; });
  return [m instanceof F, Array.isArray(m), m[1]]; });
function text() { return 1; }
check(function () { set(text, F); set(text, Function.prototype); return Function.prototype.toString.call(text); });
out = out.join("|");`,
  ],
  [
    "constructors in the way util.inherits and Buffer use them, bound functions and generators",
    `${OUTCOME}
function X() { Y.call(this); } function Y() { this.y = 1; } Y.make = function () { return new this(); };
check(function () { set(X.prototype, Y.prototype); set(X, Y); return [X.make() instanceof X, new X() instanceof Y, new X().y, get(X) === Y]; });
function* gen() { yield 1; }
check(function () { set(gen, Y); return [gen().next().value, typeof gen.make]; });
check(function () { var bound = Y.bind(null); set(bound, X); return [typeof bound.make, get(bound) === X]; });
out = out.join("|");`,
  ],
])(
  "agrees with node: %s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  },
  SLOW,
);

it(
  "a class is the run-time abort: `super(…)` constructs the heritage of its definition",
  async () => {
    await abortsAtRunTime(
      `class A {} class B extends A {} class C {} Object.setPrototypeOf(B, C); new B();`,
      runnerOptions(),
    );
  },
  SLOW,
);
