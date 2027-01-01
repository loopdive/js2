---
id: 10816
title: "jest compiles as a whole package: the npm page gives it the time"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: test
area: testing
language_feature: commonjs
goal: npm-library-support
sprint: current
related: [10490, 10511, 10727]
---

# jest compiles as a whole package: the npm page gives it the time

The npm page shows the compile of jest 30.4.2 as failed: it stops after 900 s. Since the work on large programs (issue
10727 and before) jest compiles, with 604 files and 5 MB of source.

## Implementation Plan

- `timeoutMs` and `tightHeap` in the entry of jest in `tests/dogfood/npm-compat-catalog.json`, as for webpack.

## Test Results

2027-01-01, four cores, 16 GB, `npm-compat-catalog-harness.mjs --package jest`: compiled in 1,494 s, 45.4 MB, at most
10.7 GB. A build for Node with `prefer: "quick-build"` (910 s, 78.9 MB) loads jest and gives Node's answers to five
questions about its exports, among them `getVersion()`. No test was run with jest on js2 yet.
