---
id: 10427
title: "Finish the root test files within each CI shard's deadline"
status: in-review
sprint: current
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: infrastructure
area: ci
goal: ci-hardening
parent: 10339
related: [10340, 7860, 7901, 8546]
assignee: "ttraenkler/codex"
---

# Finish the root test files within each CI shard's deadline

## Evidence

The [merged gate on main](https://github.com/loopdive/js2/actions/runs/52385377036/job/162198049636)
could not score the suite on `2af4f9138acf`. Its [twelve partials](https://github.com/loopdive/js2/actions/runs/52385377036/artifacts/18106709228)
list 6,222 distinct expected files and 5,099 distinct results. Eleven shards stopped before they finished.
Only shard 9 covered its whole list. The 1,123 missing results prevent the first baseline.

The gate stops starting work at 85 minutes so it can write its report before the 100-minute step ends.
On [shard 12](https://github.com/loopdive/js2/actions/runs/52385377036/job/162040725185)
the first and third 150-file batches hit their separate 30-minute cap after finishing 94 and 85 files.
A file still running at that point needs another invocation on its own.

## Implementation Plan

- Split the same sorted population into smaller round-robin slices in `.github/workflows/root-suite.yml`.
  Derive the denominator from the matrix and shorten each Vitest batch. Keep the existing maximum of six
  concurrent jobs on push and twelve in the queue, the deadlines, retries and every coverage check.
- Check every file in the recorded population against the new split, including those absent from the run.
  Exercise the real suite selector, partition and merger in the existing coverage tests. Removing a
  report must still fail the merged gate. A partial run must never seed the baseline.
- Update the capacity description in `docs/ci-policy.md`. A full CI run on main and the baseline writer
  remain the evidence for seeding. A local partition test cannot establish the new run time.

## Result

The same 6,222 file names now produce six jobs with 260 files each and eighteen with 259.
All 1,123 previously missing files are assigned once. Fourteen of the original batches reached
30 minutes. The smallest number finished in one such batch was 85. The new batch limit is 75.
The matrix provides its own denominator. The scheduled detector has a different time budget
and keeps its own configuration.

The three targeted suites passed 33 tests. Replaying the original reports still refused to write
a baseline. The new coverage test accepts a complete set and rejects the same input without
the last job. A separate [test update](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10428-promote-root-expectations)
addresses the 25 unexpected passes in the original reports. Further unexpected passes may
surface when all files run.
