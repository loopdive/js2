// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #4153 — `test262-sharded.yml`'s header must describe the gating it actually has.
 *
 * ## Why this file exists
 *
 * The workflow's `on:` header claimed "full 57-shard test262 runs at PR-time AND
 * in merge_group". That describes the pre-#2519 serial-queue model; the #2519
 * slim-down moved the heavy matrix off `pull_request` and the comment outlived
 * it by months. A reader who believes it concludes that a green PR-level
 * test262 check means "no conformance regressions" — it means nothing of the
 * sort, because on a `pull_request` the two REQUIRED contexts this workflow
 * publishes pass without a measurement.
 *
 * That gap is not hypothetical: PR #4074 was parked three times on an apparent
 * `null_deref` regression PR-level checks could not have surfaced, and the
 * cause turned out to be a baseline/candidate scope asymmetry (#4141).
 *
 * #4153 replaced the comment. This file stops the comment and the conditions
 * from drifting apart again — a prose-only fix has no guard of its own, which
 * is exactly how the first one rotted for months without anyone noticing.
 *
 * The shard matrix's own condition is pinned as well: the plan decides on every other event, and it never plans a
 * measurement on a `pull_request`, because `merge-report` passes there without one.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const WORKFLOW = readFileSync(resolve(ROOT, ".github/workflows/test262-sharded.yml"), "utf8");

/** The `on:` header block — everything above the first top-level `jobs:` key. */
function headerBlock(text: string): string {
  const end = text.indexOf("\njobs:");
  expect(end, "workflow has no top-level `jobs:` key").toBeGreaterThan(0);
  return text.slice(0, end);
}

/** Slice one job out of `jobs:` by name, up to the next sibling job key. */
function jobBlock(text: string, name: string): string {
  const start = text.indexOf(`\n  ${name}:\n`);
  expect(start, `job not found: ${name}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z_][\w-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("#4153 — the heavy test262 matrix is not PR-gated, and the header says so", () => {
  it("merge-report passes on a pull request without a measurement", () => {
    const block = jobBlock(WORKFLOW, "merge-report");
    expect(block).toContain("- name: No-op pass (pull request)");
    expect(block).toContain("if: github.event_name == 'pull_request'");
  });

  it("the plan measures in the queue, after a push, daily and on dispatch — not on a pull request", () => {
    const plan = jobBlock(WORKFLOW, "compiler-path-measurement-plan");
    const condition = plan.slice(plan.indexOf("\n    if:"), plan.indexOf("\n    runs-on:"));
    for (const event of ["merge_group", "push", "schedule", "workflow_dispatch"]) expect(condition).toContain(event);
    expect(condition).not.toContain("pull_request");
  });

  it("the header no longer claims PR-time shard runs", () => {
    const header = headerBlock(WORKFLOW);

    // The exact stale claim that #4153 removed.
    expect(header).not.toContain("test262 runs at PR-time AND in merge_group");
    expect(header).not.toMatch(/developers see test262\s*\n?\s*#?\s*regressions on PR push/);
  });

  it("the header states the matrix does not run at PR time", () => {
    const header = headerBlock(WORKFLOW);

    expect(header).toMatch(/does NOT run at PR time/i);
    expect(header).toMatch(/merge_group/);
  });
});
