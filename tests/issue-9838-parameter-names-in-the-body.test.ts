// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9838) A `var` or a function of the body may have the name of a parameter also where the list has patterns, defaults
// or a rest parameter. And an arguments object is iterated in a program that has no array.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { abortBodies, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 60_000;

/** Programs that set `out`, by what they show. */
type Programs = Readonly<Record<string, string>>;

const VARS: Programs = {
  "an object pattern": "function f({ x, y }) { var y = y + 1; return [x, y]; } var out = String(f({ x: 1, y: 2 }));",
  "an array pattern": 'function f([x, y]) { var x = "a" + x, y; return [x, y]; } var out = String(f([1, 2]));',
  "a default": "function f(x, y = x) { var x = 9; var y = y + 1; return [x, y]; } var out = f(1) + ';' + f(1, 5);",
  "a rest parameter": "function f(x, ...r) { var r = r.length, x = x + r; return x; } var out = String(f(1, 2, 3));",
  "a value on one path":
    "function f({ x, c }) { if (c) { var x = 8; } return x; } var out = f({ x: 1, c: 1 }) + ';' + f({ x: 1 });",
  "a value after the end": "function f({ x }) { return x; var x = 3; } var out = String(f({ x: 1 }));",
  "a closure of the body":
    "function f({ x }) { const g = () => x++; var x = x + 1; g(); return x; } var out = String(f({ x: 1 }));",
  "the heads of loops": `function f({ x, y, z }) {
  let s = ""; for (var x = 0; x < 2; x++) s += x; for (var y of [7, 8]) s += y; for (var z in { k: 1 }) s += z;
  return [s, x, y, z];
}
var out = String(f({ x: 1, y: 2, z: 3 }));`,
  "an arrow function": "const f = ({ x }) => { var x = x + 1; return x; }; var out = String(f({ x: 1 }));",
  "a class": `class C { constructor({ x }) { var x = x + 1; this.x = x; } m(y = 2) { var y = y + this.x; return y; } }
var out = String(new C({ x: 1 }).m());`,
  "a generator": "function* f({ x }) { yield x; var x = x + 1; yield x; } var out = [...f({ x: 1 })].join();",
};

const PATTERN_VARS: Programs = {
  "a parameter of a simple list":
    "function f(x, y) { var { x } = { x: y + 1 }; return [x, y]; } var out = String(f(1, 2));",
  "one with a default":
    "function f(x, y = 2) { var { x, y = 5 } = { x: y + 1 }; return [x, y]; } var out = String(f(1));",
  "one that a closure shares":
    "function f(x) { const g = () => x; var [x] = [x + 1]; return [g(), x]; } var out = String(f(3));",
  "one that a method of the list shares":
    "function f(x, o = { g() { return x; } }) { var [x] = [9]; return [x, o.g()]; } var out = String(f(1));",
  "in the head of a loop": 'function f(x) { for (var [x] of [["a"], ["b"]]); return x; } var out = f(5);',
};

const FUNCTIONS: Programs = {
  "an object pattern":
    "function f({ x, y }) { function y() { return 7; } return [x, y()]; } var out = String(f({ x: 1, y: 2 }));",
  "a default another reads":
    "function f(y, z = y) { function y() { return 7; } return [z, y()]; } var out = String(f(1));",
  "a rest parameter": "function f(...r) { function r() { return 7; } return r(); } var out = String(f(1, 2));",
  "a `var` too":
    "function f([y]) { var a = y(); var y = 3; function y() { return 7; } return [a, y]; } var out = String(f([2]));",
  "one that calls itself":
    "function f({ y }) { function y(n) { return n ? n * y(n - 1) : 1; } return y(5); } var out = String(f({}));",
  "one a closure of the list reads":
    "function f(x, g = () => x) { function x() { return 7; } return [x(), g()]; } var out = String(f(1));",
  "one a closure of a method's list reads":
    "class C { m(x, g = () => x) { function x() { return 7; } return [x(), g()]; } } var out = String(new C().m(1));",
  "a method": "class C { m(a = 1) { function a() {} return typeof a; } } var out = new C().m();",
};

/** No program has an array: its own text would bring one in. */
const ARGUMENTS: Programs = {
  "a pattern":
    "function f() { var [a, b] = arguments; arguments[0] = 5; return a + ';' + b + ';' + arguments[0]; } var out = f(1, 2);",
  "a loop": 'function f() { let s = ""; for (const x of arguments) s += x; return s; } var out = f(1, "b");',
  "a collection": "function f() { return new Set(arguments).size; } var out = String(f(1, 2, 1));",
  "`yield*`": 'function* f() { yield* arguments; } let s = ""; for (const x of f(1, 2)) s += x; var out = s;',
  "its method":
    "function f() { const i = arguments[Symbol.iterator](); i.next(); return i.next().value; } var out = f(1, 'b');",
};

/** The closure of the list keeps the parameter's binding, and the `var` writes the body's: two for one name. A function that
 * takes its parameters as numbers, as it is called here, has no lowering for that. */
const SEPARATE: Programs = {
  "a closure": "function f(x, g = () => x) { var x = 9; return [x, g()]; } var out = String(f(1));",
  "a field of a class":
    "function f(x, C = class { v = x; }) { var x = 9; return [x, new C().v]; } var out = String(f(1));",
  "an `eval`": 'function f(x, g = eval("() => x")) { var x = 9; return [x, g()]; } var out = String(f(1));',
};

const NO_CELL = 'f: ir/from-ast: closure mutable capture "x" has no cell in scope (f)';

const GROUPS = { "a `var` over": VARS, "a `var` pattern over": PATTERN_VARS, "a function over": FUNCTIONS };

describe.each(["wasmgc", "linear"] as const)("#9838 — on %s", (backend) => {
  const options = { ...runnerOptions(), ...laneOptions(backend) };
  const agree = (programs: Programs) =>
    it.each(Object.entries(programs))(
      "%s",
      async (_name, source) => agreesWithNode(source, true, options, freshRealmOut),
      SLOW,
    );
  describe.each(Object.entries(GROUPS))("%s", (_group, programs) => agree(programs));
  describe("the arguments object iterated by", () => agree(ARGUMENTS));
  describe("a `var` apart from the parameter is refused, which the list shows to", () => {
    it.each(Object.entries(SEPARATE))(
      "%s",
      async (_name, source) => expect(await abortBodies(source, options)).toEqual([NO_CELL]),
      SLOW,
    );
  });
});
