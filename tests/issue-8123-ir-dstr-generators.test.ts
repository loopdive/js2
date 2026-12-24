// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8123 — a sync generator function expression on the Prepared path: its closure runs the entry (parameters,
// patterns, defaults, `this`) at the call and hands the bound values to its generator body unit, whose frame the
// generator object resumes. An arguments binding written in parentheses and a body the generator producer or the native
// frame would refuse at build refuse by name: the closure, not the program. (#8348) A captured cell is held.
import { describe, expect, it } from "vitest";

import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const probes = `function t(f) { try { return String(f()); } catch (e) { return "E:" + e.constructor.name; } }
`;

describe("#8123 generator function expressions on the Prepared path", () => {
  it(
    "the call runs the entry and stays lazy; parameters, defaults and written parameters reach the body",
    async () =>
      agreesWithNode(
        `${probes}var log = 0;
var lazy = function* (a) { log = log * 10 + a; yield a; log = log * 10 + 9; return 7; };
var it = lazy(1); var out = log + "|";
out += t(function () { var r = it.next(); return r.value + ":" + r.done; }) + "," + log + ",";
out += t(function () { var r = it.next(); return r.value + ":" + r.done; }) + "," + log + "|";
var sum = function* (a, b = 3) { yield a + b; a = a * 10; yield a; };
var s = sum(2); out += s.next().value + "," + s.next().value + "," + s.next().done + "|";
var head = function* ([a]) { yield a; };
out += t(function () { head(null); return "called"; }) + "," + head([7]).next().value + "|";
var once = function* () { yield 1; yield 2; };
var [x, y] = once(); out += x + y;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "the function object: its own name, its own prototype per evaluation, no [[Construct]], and its receiver",
    async () =>
      agreesWithNode(
        `${probes}var self = function* named() { yield named; };
var make = function () { return function* () {}; };
var g = function* () {};
var o = { m: function* () { yield this; } };
var out = [
  self().next().value === self,
  Object.getPrototypeOf(g()) === g.prototype,
  make().prototype !== make().prototype,
  g.name + self.name + self.length,
  t(function () { return new g(); }),
  o.m().next().value === o,
].join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "an arguments binding written in parentheses refuses by name: the closure's body is the run-time abort",
    async () => {
      expect(
        await abortBodies(
          `var g = function* () { (arguments) = 1; yield arguments; };\nvar it = g();`,
          runnerOptions(),
        ),
      ).toEqual([
        expect.stringMatching(
          /^(<module-init>__closure_\d+): ir\/from-ast: arguments object beyond arguments\.length \(\1\)$/,
        ),
      ]);
    },
    SLOW,
  );
  // Review of #8123: a body the build would refuse makes its closure the run-time abort, so a program that never
  // calls it runs, as on main (where the enclosing function aborted).
  it.each([
    // (#8128) A yield inside an `if` or a loop is taken, (#8137) and one inside a `try`, (#8139) and a `yield*`,
    // (#8348) and a hoisted function declaration or an inner closure.
    // (#8125) A string constant and a top-level `throw` are taken, (#8595) and a computed string held across a yield.
    ["a comparison's plain i32", 'var g = function* () { yield "a" === "b"; };'],
  ])(
    "an uncalled generator expression with %s aborts at its call",
    async (_, generator) => {
      const program = `function outer() { ${generator} return 0; }\nvar out = "ok";`;
      await agreesWithNode(program, true, runnerOptions());
      expect(await abortBodies(program, runnerOptions())).toEqual([
        "outer__closure_0: ir/from-ast: outer__closure_0__generator: the generator producer cannot represent its body",
      ]);
    },
    SLOW,
  );
});
