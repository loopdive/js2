// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// ES5 §13.2.2_A18: a sloppy arguments object's non-enumerable `callee` own
// property must participate in `with` HasBinding before the outer environment.
// Keep the upstream pair here verbatim through the authoritative Test262
// runner, then pin the declaration/expression identity controls that establish
// the property is still the actual function object.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectScriptCompletes } from "./helpers/answers-as-node.js";
import { runTest262File } from "./test262-runner.js";

const ES5_FUNCTION_CALLEE_WITH_FILES = [
  "language/statements/function/S13.2.2_A18_T1.js",
  "language/statements/function/S13.2.2_A18_T2.js",
] as const;

describe("ES5 §13.2.2_A18 arguments.callee in with", () => {
  it.each(ES5_FUNCTION_CALLEE_WITH_FILES)("passes the exact Test262 row %s", async (file) => {
    const result = await runTest262File(
      join("test262/test", file),
      "language/statements/function",
      30_000,
      "standalone",
    );
    expect(result.status, `${file}: ${result.reason ?? result.error ?? ""}`).toBe("pass");
  });

  it("is the function itself for a declaration and for an expression", () =>
    expectScriptCompletes(`
      function declared() { return arguments; }
      if (declared().callee !== declared) throw new Error("declaration");
      var expression = function () { return arguments.callee; };
      if (expression() !== expression) throw new Error("expression");
    `));
});
