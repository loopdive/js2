// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8720) A Prepared program with no top-level code to run compiles where a function nobody calls calls through a value:
// no module-init installs the realm's built-in caller there, so what needs the caller aborts by name. Calls that run
// are the second test.
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const CALLS = [
  "return a.map(Math.abs);",
  "return Boolean(...a);",
  "return Math.abs.call(null, a);",
  "var f = String; return f(a);",
  "return new Math.abs(1);",
  "return JSON.parse(a);",
  "return Reflect.apply(a, null, [1]);",
  "return Reflect.construct(a, []);",
  "return Promise.resolve(a).then(String);",
  "var f = Function.prototype.bind; return new a();",
  "return a.replace(/x/g, a.b);",
  "return a.replace(/x/, function (m) { return m; });",
  "return [a.replace(/x/, a.b), /x/[Symbol.replace](a, a.b)];",
];
/** What stands beside the uncalled function: each makes the program hold different function values, none is top-level code. */
const REST = [" var x = 1;", " var g = function () {};", " class A { m() { return 1; } }"];

describe("#8720 calls through values in a program without top-level code", () => {
  it.each(CALLS)(
    "compiles an uncalled function with `%s`",
    async (body) => {
      for (const rest of REST)
        for (const row of await abortBodies(`function never(a) { ${body} }${rest}`, runnerOptions()))
          expect(row).toMatch(/^never: /);
    },
    SLOW,
  );

  it(
    "compiles a class whose uncalled members call through values",
    async () => {
      const calls = ["Math.abs.call(null, this)", "this.f(...this.a)", "this.a.push(...this.a)"];
      for (const member of ["m(a)", "static m(a)", "get m()", "constructor(a)"])
        for (const call of calls) await abortBodies(`class A { ${member} { this.b = ${call}; } }`, runnerOptions());
      for (const call of ["a(...a)", "Boolean(...a)", "a.push(...a)"])
        await abortBodies(`class A { m(a) { return ${call}; } }`, runnerOptions());
    },
    SLOW,
  );

  it(
    "answers such calls as node where top-level code calls the function",
    async () => {
      await agreesWithNode(
        `function all(a) { var f = String; return [a.map(String), String.call(null, a), Math.max.apply(null, a), f(a)]; }
function go(a, b) { return a.replace(/x/g, b); }
var out = all([-1, 2]).concat(go("axbx", "y"), go("axbx", function (m) { return m + "z"; })).join("|");`,
        true,
        runnerOptions(),
      );
    },
    SLOW,
  );

  it(
    "converts an object whose method is a constructor where an `instanceof` reads another's `prototype`",
    async () => {
      const convert = `var o = { toString: String }; try { return (o + "").length; } catch (e) { return e instanceof TypeError; }`;
      expect(await abortBodies(`function never() { ${convert} }`, runnerOptions())).toEqual([]);
      await agreesWithNode(`function run() { ${convert} }\nvar out = String(run());`, true, runnerOptions());
    },
    SLOW,
  );
});
