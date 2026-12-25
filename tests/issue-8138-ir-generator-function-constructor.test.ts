// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8138 — %GeneratorFunction% is a held realm entry on the Prepared path where the program reads `Function`: the
// `constructor` of %GeneratorFunction.prototype% (whose shape is then whole), with its own `length`, `name` and
// `prototype`, linked to %Function%. Its call and construction (dynamic code) end at the run-time abort.
import { describe, expect, it } from "vitest";

import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const generators = `var F = Function;
function* g() { yield 1; }
var o = { *m() {} };
class C { *m() {} static *s() {} }
var GFP = Object.getPrototypeOf(g), GF = GFP.constructor, GP = Object.getPrototypeOf(g.prototype);
function attrs(x, k) { var d = Object.getOwnPropertyDescriptor(x, k); return "" + d.writable + d.enumerable + d.configurable; }
`;

describe("#8138 %GeneratorFunction%", () => {
  it(
    "is every generator function's constructor, with its own properties and [[Prototype]] %Function%",
    () =>
      agreesWithNode(
        `${generators}var out = [typeof GF, g.constructor === GF, o.m.constructor === GF, C.prototype.m.constructor === GF,
  C.s.constructor === GF, GF !== Function, GF.length, GF.name, GF.prototype === GFP, GFP.prototype === GP,
  attrs(GF, "length"), attrs(GF, "name"), attrs(GF, "prototype"), attrs(GFP, "constructor"),
  Object.getOwnPropertyNames(GF).sort().join("|"), Object.getPrototypeOf(GF) === Function,
  Object.prototype.toString.call(GF), Object.isExtensible(GF)].join();`,
      ),
    SLOW,
  );

  it(
    "answers instanceof, isPrototypeOf and the walks over its chain",
    () =>
      agreesWithNode(
        `${generators}function plain() {}
var out = [g instanceof GF, plain instanceof GF, GF instanceof Function, GF instanceof Object,
  Function.isPrototypeOf(GF), Function.isPrototypeOf(g), Function.isPrototypeOf(plain),
  Function.prototype.isPrototypeOf(GF), GFP.isPrototypeOf(g), g.prototype instanceof GF].join();`,
      ),
    SLOW,
  );

  it(
    "makes %GeneratorFunction.prototype% whole: its own keys and a for-in over a generator function",
    () =>
      agreesWithNode(
        `${generators}g.x = 1;
var keys = []; for (var k in g) keys.push(k);
var inherited = []; for (var k in GFP) inherited.push(k);
var out = [keys.join("|"), inherited.length, Object.getOwnPropertyNames(GFP).sort().join("|"),
  GFP.hasOwnProperty("constructor"), Object.keys(GF).length, "constructor" in g, GFP.propertyIsEnumerable("constructor"),
  typeof g.call, g.hasOwnProperty("constructor")].join();`,
      ),
    SLOW,
  );

  it(
    "keeps its read-only properties and lets a delete of %GeneratorFunction.prototype%'s `constructor` uncover %Function%",
    () =>
      agreesWithNode(
        `${generators}GF.prototype = 1; GFP.constructor = 2;
var strict = (function () { "use strict"; try { GFP.constructor = 3; return "no"; } catch (e) { return e instanceof TypeError; } })();
var kept = [GF.prototype === GFP, GFP.constructor === GF, strict].join();
var deleted = [delete GF.length, GF.hasOwnProperty("length"), delete GFP.constructor, g.constructor === Function].join();
var out = kept + ";" + deleted;`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  // Only a row that lists every own key (`listsEveryOwnKey`, %GeneratorFunction.prototype%'s) is walked whole by a
  // for-in: %Date.prototype% beside a computed-key query holds every member but its row lists no @@toPrimitive.
  // (#8117) Already failed on main before this file was touched (#8547): expected to fail until triaged.
  it.fails.each([["a for-in", "(function () { var n = 0; for (var x in Date.prototype) n++; return n; })()"]])(
    "ends at the run-time abort for %s over %Date.prototype% held whole",
    async (_, walk) => {
      const source = `var k = "toGMTString"; var h = Object.prototype.hasOwnProperty.call(Date.prototype, k);
var out = String(${walk});`;
      expect(await abortsAtRunTime(source, runnerOptions())).toMatch(/:builtins:unmodelled:%Date\.prototype%$/);
    },
    SLOW,
  );

  // The chain walks read a function's immediate [[Prototype]] only (`functionChainAnswer`'s `parentTest`): a chain that
  // reaches %GeneratorFunction.prototype% or %Function% further up is refused or aborts.
  // (#8117) Already failed on main before this file was touched (#8547): expected to fail until triaged.
  it.fails.each([
    ["a class extending %GeneratorFunction%", "GF"],
    ["a class extending Function", "Function"],
    ["a class extending a generator function", "g"],
  ])(
    "refuses %s at select",
    async (_, heritage) => {
      const source = `${generators}class X extends ${heritage} {}\nvar out = Function.isPrototypeOf(X);`;
      expect(await refusal(source, runnerOptions())).toContain("evaluates its extends clause at its definition");
    },
    SLOW,
  );

  it(
    "is the [[Prototype]] a function can be given (#9020)",
    () =>
      agreesWithNode(
        `${generators}var f = Object.setPrototypeOf(function () {}, GF);
var out = [typeof f, Object.getPrototypeOf(f) === GF, f instanceof Function, f.prototype === GF.prototype].join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it.each([
    ["a call of %GeneratorFunction%", "GF('yield 1')"],
    ["a construction of %GeneratorFunction%", "new GF('yield 1')"],
  ])(
    "ends at the run-time abort for %s",
    async (_, call) => {
      await abortsAtRunTime(`${generators}var out = typeof ${call};`, runnerOptions());
    },
    SLOW,
  );
});
