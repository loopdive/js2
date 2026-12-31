// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Focused coverage for the final ES5 standalone residual cluster. The exact
// rows pin the externally visible fixes; the small controls exercise the
// conservative declines around the new native paths.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runTest262File } from "./test262-runner.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const TEST262_ROOT = "test262";
const TEST262 = join(TEST262_ROOT, "test");
const TEST262_READY = existsSync(join(TEST262_ROOT, "harness", "assert.js"));

const EXACT_HOST_FREE_ROWS = [
  "language/statements/function/S13.2.2_A11.js",
  "built-ins/Object/S9.9_A6.js",
  "built-ins/Function/15.3.5.4_2-95gs.js",
  "built-ins/Object/defineProperty/15.2.3.6-4-116.js",
  "built-ins/Object/defineProperty/15.2.3.6-4-159.js",
] as const;

const EXACT_RUNTIME_EVAL_ROWS = [
  "language/statements/with/S12.10_A1.5_T1.js",
  "annexB/language/eval-code/direct/func-switch-case-eval-func-init.js",
  "annexB/language/eval-code/direct/func-switch-case-eval-func-existing-var-no-init.js",
] as const;

const EXACT_HOST_REGRESSION_ROWS = ["built-ins/eval/name.js"] as const;

describe.skipIf(!TEST262_READY)("ES5 standalone residual cluster", () => {
  it.each(EXACT_HOST_REGRESSION_ROWS)("keeps the host lane valid for %s", async (file) => {
    const result = await runTest262File(join(TEST262, file), "issue-4516-es5-host-regression", 120_000);
    expect(result.status, `${file}: ${result.reason ?? result.error ?? ""}`).toBe("pass");
  });

  it.each(EXACT_HOST_FREE_ROWS)("passes the exact residual row %s", async (file) => {
    const result = await runTest262File(join(TEST262, file), "issue-4516-es5-residuals", 120_000, "standalone");
    expect(result.status, `${file}: ${result.reason ?? result.error ?? ""}`).toBe("pass");
  });

  describe("runtime-eval exact rows", () => {
    it.each(EXACT_RUNTIME_EVAL_ROWS)("passes %s", async (file) => {
      const result = await runTest262File(join(TEST262, file), "issue-4516-es5-residuals", 120_000, "standalone");
      expect(result.status, `${file}: ${result.reason ?? result.error ?? ""}`).toBe("pass");
    });
  });
});

describe("#4516 runtime-eval exact rows", () => {
  itAnswersAsNode([
    [
      "keeps a callable fnctor member working beside the missing-call guard",
      `function Factory() {
  this.run = function () { return 7; };
}
var instance = new Factory();
export function test() { return instance.run() === 7 ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "declines the synthetic Function self-binding proof after reassignment",
      `var generated = Function("return 7;");
generated = function () { return 9; };
export function test() { return generated(); }`,
      { test: [] },
    ],
    [
      "keeps primitive Object coercion on the wrapper path",
      `export function test() {
  return Object(3).constructor === Number && Object(true).constructor === Boolean ? 1 : 0;
}`,
      { test: [] },
    ],
    [
      "keeps ArraySetLength growth absent for an initially dense number array",
      `export function test() {
  var value = [0, 1, 2];
  Object.defineProperty(value, "length", { value: 5 });
  return value.length === 5 && !value.hasOwnProperty("3") && !value.hasOwnProperty("4") &&
    value[4] === undefined ? 1 : 0;
}`,
      { test: [] },
    ],
    [
      "does not populate the dynamic getter from an unallocated structural type",
      `var harness = { global: globalThis, gc: function () {} };
       export function test(k: string): number { return (harness as any)[k] ? 1 : 0; }`,
      { test: ["abc"] },
    ],
  ]);
});
