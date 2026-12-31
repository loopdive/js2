---
id: 10753
title: "npm page: webpack compiles as a whole package but the page stops it after 15 minutes"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: easy
reasoning_effort: low
task_type: test
area: dogfood
goal: npm-library-support
related: [10484, 10727, 10739, 10743]
---

# Give webpack, isexe and which the time they need on the npm page

## Problem

webpack 5.109.2 with all its dependencies compiles since #10727 and #10739: 42 minutes, at most 11.6 GB for the process,
65.7 MB (2026-12-31, four cores, `--heap-growing-percent=15`). The page stops the compile after 15 minutes and shows an
error. The compiled package starts, tells its version, accepts a valid configuration and refuses a wrong one with a
message as long as in Node.

`isexe` and `which` have Node's file modules since #10743. Their driver takes 150 to 200 seconds to compile there and the
page gives it 120.

## Implementation Plan

- `tests/dogfood/npm-compat-catalog.json`: webpack gets `timeoutMs` and `tightHeap`, as TypeScript has (#10484). 65
  minutes are half as much again as measured. The entry and the lanes take at most 4 hours 25 minutes together; the job
  has 5 hours 50 minutes.
- `scripts/lib/npm-compat-limits.mjs`: `isexe` and `which` join the packages with 15 minutes.

### Acceptance criteria

- `packagePerfLimits` answers these limits; those of all other packages stay as they are.
- Quality: no new kind of limit.
