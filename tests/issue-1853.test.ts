// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1853 — hard-error stability bucket. A compiler BUG (the engine rejected a
// binary the compiler claimed valid, or the `test` export was dropped) must be
// counted SEPARATELY from an expected coverage gap ("unsupported
// feature"). This validates the report aggregation.

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPORT_BUILDER = join(REPO_ROOT, "scripts", "build-test262-report.mjs");

function tmp() {
  return mkdtempSync(join(tmpdir(), "issue-1853-"));
}

// A synthetic results JSONL: one pass, one malformed-Wasm hard error, one
// missing-test-export hard error, and one UNSUPPORTED-feature compile_error
// (which must NOT count as a hard error).
const SAMPLE_JSONL = [
  { file: "a.js", category: "language/x", status: "pass", scope: "standard", scope_official: true },
  {
    file: "b.js",
    category: "language/y",
    status: "compile_error",
    error: "invalid wasm binary",
    error_category: "wasm_compile",
    hard_error: true,
    hard_error_kind: "malformed_wasm",
    scope: "standard",
    scope_official: true,
  },
  {
    file: "c.js",
    category: "language/z",
    status: "compile_error",
    error: "no test export",
    error_category: "wasm_compile",
    hard_error: true,
    hard_error_kind: "missing_test_export",
    scope: "standard",
    scope_official: true,
  },
  {
    file: "d.js",
    category: "language/w",
    status: "compile_error",
    error: "Proxy unsupported",
    error_category: "other",
    scope: "standard",
    scope_official: true,
  },
]
  .map((r) => JSON.stringify(r))
  .join("\n");

describe("#1853 — hard-error stability bucket", () => {
  it("report builder aggregates hard_errors separately from coverage", () => {
    const dir = tmp();
    const jsonl = join(dir, "results.jsonl");
    const out = join(dir, "report.json");
    writeFileSync(jsonl, `${SAMPLE_JSONL}\n`);
    execFileSync("node", [REPORT_BUILDER, "--input", jsonl, "--output", out], { cwd: REPO_ROOT });
    const report = JSON.parse(readFileSync(out, "utf-8"));

    expect(report.hard_errors).toEqual({ malformed_wasm: 1, missing_test_export: 1 });
    // The unsupported-feature compile_error stays OUT of the hard-error bucket;
    // it is only a coverage signal in error_categories.
    expect(report.hard_errors.unsupported_feature).toBeUndefined();
    expect(report.error_categories.other).toBe(1);
  });
});
