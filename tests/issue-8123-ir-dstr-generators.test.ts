// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8123 — a sync generator function expression on the Prepared path: its closure runs the entry (parameters,
// patterns, defaults, `this`) at the call and hands the bound values to its generator body unit, whose frame the
// generator object resumes. A binding the frame cannot hold (a captured cell) and the arguments object refuse by name.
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
    "an arguments object or a captured cell refuses by name: the closure's body is the run-time abort",
    async () => {
      expect(
        await abortBodies(`var g = function* () { yield arguments.length; };\nvar it = g();`, runnerOptions()),
      ).toEqual([
        "<module-init>__closure_0: ir/from-ast: a generator expression's arguments object (<module-init>__closure_0)",
      ]);
      expect(
        await abortBodies(
          `function outer(n) { var g = function* () { yield n; }; return g; }\nouter(1);`,
          runnerOptions(),
        ),
      ).toEqual([
        `outer__closure_0: ir/from-ast: a generator expression's frame cannot hold its captured cell "n" (outer__closure_0)`,
      ]);
    },
    SLOW,
  );
});
