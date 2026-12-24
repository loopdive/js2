// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8762 — a built-in global the program replaces on the Prepared path: bare reads, calls and `typeof` ask the global
// object, a saved value and every other name keep the built-in.
import { it } from "vitest";

import { printsAsNode } from "./helpers/prepared-print-agreement.js";

it.each([
  [
    "Symbol, replaced and restored in an async function",
    `(async function () {
  const original = globalThis.Symbol;
  const key = Symbol("iterator");
  globalThis.Symbol = { iterator: key };
  const o = { [Symbol.iterator]: 1 };
  print(o[key] + " " + [...[1, 2]].length + " " + typeof [][original.iterator]);
  await 1;
  globalThis.Symbol = original;
  print(typeof Symbol("q"));
})();`,
  ],
  [
    "at the top level: calls, members, typeof, delete",
    `const N = Number, O = Object;
print(Math.abs(-1)); globalThis.Math = { abs: function (x) { return "mine" + x; } }; print(Math.abs(-1) + Math.PI);
globalThis.Number = function () { return "n"; }; print(Number("5") + N("5") + (5).toFixed(1));
globalThis.Object = null; print(Object === null); print(O.keys({ a: 1 })[0]);
print(typeof Map); globalThis.Map = undefined; print(typeof Map); delete globalThis.Map;
try { Map; } catch (e) { print(e.name); }`,
  ],
  [
    "through a pattern, a loop and `this`; a local of the name stays local",
    `[globalThis.Map] = [6]; print(Map); for (globalThis.Set of [1, 2]) print(Set);
this.JSON = 7; print(JSON); function f(Set) { return Set; } print(f(4));`,
  ],
  [
    "the errors the language throws are the built-in ones",
    `globalThis.TypeError = function () {}; try { null.x; } catch (e) { print(e.name); print(e instanceof TypeError); }`,
  ],
  [
    "the object tag of a replaced `Object`",
    `print(Object.prototype.toString.call([]));
globalThis.Object = { prototype: { toString: { call: function () { return "tc"; } } } };
print(Object.prototype.toString.call([]));`,
  ],
  [
    "a field of the name is no global",
    `class A { constructor() { this.Symbol = 1; } } print(new A().Symbol); print(typeof Symbol("x") + typeof Symbol.iterator);`,
  ],
])("agrees with node: %s", async (_name, program) => printsAsNode(program), 600_000);
