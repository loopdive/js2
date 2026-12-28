// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runHarness as runJsdom } from "../dogfood/jsdom-harness.mjs";
import { packageEntryBlockReason } from "../dogfood/package-entry-harness.mjs";
import { runHarness as runRedux } from "../dogfood/redux-workload-harness.mjs";
import { runHarness as runStylelint } from "../dogfood/stylelint-lint.mjs";

const runners = new Map([
  ["jsdom", runJsdom],
  ["redux", runRedux],
  ["stylelint", runStylelint],
]);

// An unavailable comparison needs a reason even when the package's own utility tests ran.
export async function catalogWorkload(name, report) {
  const runner = runners.get(name);
  if (!runner) return undefined;
  if (report.compile?.success !== true || report.validation?.validates !== true) {
    return { kind: "api-workload", status: "blocked", reason: packageEntryBlockReason(report) };
  }
  console.log(`[npm-compat] ${name} — public API vs Node...`);
  return (await runner({ quiet: true })).tests;
}
