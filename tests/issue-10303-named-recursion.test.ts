// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const recursive = `
  function make(seed) {
    return function walk(n, add = 2) {
      if (!n) return seed;
      seed += add;
      return walk(n - 1, undefined, calls++);
    };
  }
  var calls = 0, left = make(10), right = make(20);
  var obj = { value: 7, read: function() { return this.value; } };
  var out = [left(3), right(1), left(2), calls, obj.read()].join(",");
`;

const closure = "make__closure_0";

async function checkedWat(source: string) {
  await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
  return result.wat!;
}

it("calls a named expression with its own closure even when other calls need a receiver", async () => {
  const wat = await checkedWat(recursive);
  expect(watCallTargets(wat, watFunction(wat, closure))).toContain(closure);
}, 120_000);

it("respects shadowing, arguments, receivers and a nested caller of the same name", async () => {
  const cases = `
    var f = function run(run) { return run(4); };
    var g = function run(n) { return n ? run(0, 1, 2) : arguments.length; };
    var obj = { run: function run(n) { "use strict"; return n ? run(0) : this === undefined; } };
    var h = function run(n) {
      function inner() { return run(n - 1); }
      return n ? inner() + 1 : 0;
    };
    var out = [f(function (x) { return x + 3; }), g(1), obj.run(1), h(3)].join(",");
  `;
  await agreesWithNode(cases, false, runnerOptions(), freshRealmOut);
}, 120_000);

it.each([
  { site: "a parameter default", body: "function run(n, x = n ? run(0, 7) : 0) { return x; }", caller: closure },
  {
    site: "a nested function",
    body: "function run(n) { function inner() { return run(0); } return n ? inner() : 7; }",
    caller: closure + "__closure_1",
  },
])(
  "does not specialize self references through $site",
  async ({ body, caller }) => {
    const wat = await checkedWat(`
    function make() { return ${body}; }
    var out = String(make()(1));
  `);
    expect(watFunctionNames(wat)).toContain(closure);
    expect(watCallTargets(wat, watFunction(wat, caller))).not.toContain(closure);
  },
  120_000,
);

it("a direct eval in the parameter scope can shadow the named expression", async () => {
  await agreesWithNode(
    `
      function other() { return 19; }
      var f = function run(n, x = eval("var run = other")) {
        return n ? run(0, 7) : x;
      };
      var out = String(f(1));
    `,
    false,
    runnerOptions(),
    freshRealmOut,
  );
}, 120_000);
