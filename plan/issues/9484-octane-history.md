---
id: 9484
title: "The benchmark page shows how the speed of each Octane program changed"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
goal: performance
related: [9435, 9481]
---

# #9484: the benchmark page shows how the speed of each Octane program changed

## Problem

Each refresh replaces `benchmarks/results/octane.json`, so the page has a trend for the npm packages and the micro
benchmarks, but none for Octane.

## Implementation Plan

- `benchmarks/octane/publish.mjs` reads the file it replaces and keeps its warm times in `history`: one entry
  `{ generatedAt, js2Commit, programs: [{ name, wasmUs, jsUs }] }` per earlier run. The history stays in the same file,
  so the refresh workflow, the list of artifacts and the site build do not change.
- `scripts/benchmark-lifecycle.mjs` checks the order of the runs and their figures.
- `benchmark-programs.js` turns the runs into trends with the helper that npm and the micro benchmarks use. Speeds are
  relative to V8 in the same run, because runs come from different machines.

## Result

The first file, of 2026-12-25 15:33 UTC, becomes the first entry. The trend shows from the next refresh on.

Tests: `tests/issue-9484-octane-history.test.ts`, `tests/benchmark-lifecycle.test.ts`.
