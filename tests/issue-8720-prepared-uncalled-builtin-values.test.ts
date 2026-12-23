// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8720) A Prepared program with no top-level code to run compiles where a function nobody calls calls a built-in
// through a value: there is no module-init to install the realm's built-in caller, so that function's body aborts by
// name. Calls that run are the second test.
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const CALLS = [
  "return a.map(Math.abs);",
  "return Boolean(...a);",
  "return String?.(a);",
  "return Math.abs.call(null, a);",
  "var f = String; return f(a);",
  "return new Math.abs(1);",
];

describe("#8720 built-ins called through values in a program without top-level code", () => {
  it.each(CALLS)(
    "compiles an uncalled function with `%s`",
    async (body) => {
      for (const rest of ["", " var x = 1;", " var g = function () {};"])
        for (const row of await abortBodies(`function never(a) { ${body} }${rest}`, runnerOptions()))
          expect(row).toMatch(/^never: /);
    },
    240_000,
  );

  it("answers such calls as node where top-level code calls the function", async () => {
    await agreesWithNode(
      `function all(a) { var f = String; return [a.map(String), String.call(null, a), Math.max.apply(null, a), f(a)]; }
var out = all([-1, 2]).join("|");`,
      true,
      runnerOptions(),
    );
  }, 240_000);
});
