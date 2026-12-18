// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8130 — %GeneratorFunction.prototype% is a held realm object on the Prepared path: every generator function's
// [[Prototype]], with its own `prototype` and @@toStringTag, linked to Function.prototype (a realm entry), so a walk
// from a generator function or from %GeneratorFunction.prototype% reaches Function.prototype and Object.prototype.
// (#8138) Its `constructor`, %GeneratorFunction%, is held only where the program reads `Function`
// (`tests/issue-8138-ir-generator-function-constructor.test.ts`): elsewhere a read of it, and a walk that must list it,
// end at the run-time abort.
import { describe, it } from "vitest";

import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const generators = `function* g(a, b) { yield a; }
function plain() {}
var e = function* () {}, o = { *m() {} };
class C { *m() {} static *s() {} }
var GFP = Object.getPrototypeOf(g);
`;

describe("#8130 %GeneratorFunction.prototype%", () => {
  it(
    "is the [[Prototype]] of every generator function, linked to Function.prototype",
    () =>
      agreesWithNode(
        `${generators}var same = [e, o.m, C.prototype.m, C.s].map(function (f) { return Object.getPrototypeOf(f) === GFP; });
var out = [same.join(), Object.getPrototypeOf(GFP) === Function.prototype, Object.isExtensible(GFP),
  GFP.prototype === Object.getPrototypeOf(g.prototype), g.prototype.constructor === GFP,
  Object.getPrototypeOf(plain) === Function.prototype].join();`,
      ),
    SLOW,
  );

  it(
    "owns `prototype` and @@toStringTag with their attributes, and %GeneratorPrototype% owns `constructor`",
    () =>
      agreesWithNode(
        `${generators}var GP = Object.getPrototypeOf(g.prototype);
function attrs(o, k) { var d = Object.getOwnPropertyDescriptor(o, k); return "" + d.writable + d.enumerable + d.configurable; }
var out = [attrs(GFP, "prototype"), attrs(GFP, Symbol.toStringTag), GFP[Symbol.toStringTag], g[Symbol.toStringTag],
  attrs(GP, "constructor"), GP.hasOwnProperty("constructor"), plain[Symbol.toStringTag]].join();`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a read through it reaches Function.prototype and Object.prototype",
    () =>
      agreesWithNode(
        `${generators}Function.prototype.x = 3;
var h = g.bind(null, 7);
var out = [GFP.call === Function.prototype.call, GFP.hasOwnProperty === Object.prototype.hasOwnProperty,
  GFP.hasOwnProperty("call"), "call" in GFP, "zz" in GFP, g.x, typeof g.call, g.call(null, 5).next().value,
  h().next().value, g.length, g.name].join();`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "instanceof, isPrototypeOf and Object.prototype.toString walk through it",
    () =>
      agreesWithNode(
        `${generators}var heir = Object.create(GFP);
var out = [g instanceof Function, g instanceof Object, GFP instanceof Function, heir instanceof Function,
  Function.prototype.isPrototypeOf(GFP), GFP.isPrototypeOf(g), GFP.isPrototypeOf(plain),
  Object.prototype.isPrototypeOf(g), Object.prototype.toString.call(g), Object.prototype.toString.call(plain),
  typeof heir.call].join();`,
      ),
    SLOW,
  );

  it(
    "Object.prototype.toString tags it and its heirs GeneratorFunction",
    () =>
      agreesWithNode(
        `${generators}var heir = Object.create(GFP), deep = Object.create(heir);
var out = [GFP, heir, deep, g].map(function (v) { return Object.prototype.toString.call(v); }).join();`,
      ),
    SLOW,
  );

  it(
    "in a program that names Symbol, tags it GeneratorFunction and ends an heir's tag at the run-time abort",
    async () => {
      const symbol = `${generators}var heir = Object.create(GFP), tag = typeof Symbol.toStringTag;\n`;
      await agreesWithNode(`${symbol}var out = Object.prototype.toString.call(GFP);`, true, runnerOptions());
      await abortsAtRunTime(`${symbol}var out = Object.prototype.toString.call(heir);`, runnerOptions());
    },
    SLOW,
  );

  it(
    "an ordinary chain walk still reads the global object's link directly",
    () =>
      agreesWithNode(
        `${generators}function F() {}
var glob = (function () { return this; })();
var out = [glob instanceof Object, glob instanceof F, F.prototype.isPrototypeOf(glob),
  Object.prototype.isPrototypeOf(glob)].join();`,
      ),
    SLOW,
  );

  it(
    "an heir's write of Function.prototype's read-only `name` does not create an own property",
    () =>
      agreesWithNode(
        `${generators}var heir = Object.create(GFP);
heir.name = "x";
var out = [heir.hasOwnProperty("name"), heir.name === Function.prototype.name].join();`,
      ),
    SLOW,
  );

  it.each([
    ["a read of %GeneratorFunction.prototype%'s constructor", "typeof GFP.constructor"],
    ["%GeneratorFunction.prototype%'s own constructor", "GFP.hasOwnProperty('constructor')"],
    ["a for-in over a generator function", "(function () { var k = []; for (var x in g) k.push(x); return k; })()"],
  ])(
    "ends at the run-time abort for %s where the program does not read `Function`",
    async (_, read) => {
      await abortsAtRunTime(`${generators}var out = String(${read});`, runnerOptions());
    },
    SLOW,
  );
});
