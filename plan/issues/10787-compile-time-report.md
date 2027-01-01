---
id: 10787
title: "The queue writes on each PR how much longer its compiler takes"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: ci-hardening
related: [9322, 10721, 10782]
---

# The queue writes on each PR how much longer its compiler takes

## Problem

A test262 run is compile time, and every round of the merge queue waits for one. On 2026-12-31 a run went from about 915
to about 1,090 runner-minutes within a day (sum of the shard times of the queue's runs), because several PRs made the
compiler slower. No check showed it; each had to be found by a bisection afterwards.

Project-lead decision of 2026-12-31: the check runs along and writes its figure on the PR, but holds nothing up.

## Implementation Plan

- `benchmarks/compile-time/run.mts` bundles the compiler of the base commit and that of the working tree and compiles
  the same test262 programs, with their harness and the options of the queue, with both.
- Both compilers run in turns in one process, four processes at a time. The order changes from program to program, the
  load order from process to process.
- A job of its own in `ci.yml`, for queue entries that change `src/`, so that the speed guard's timings stay undisturbed.
  It is `continue-on-error` and nothing needs it. `scripts/comment-compile-time.mjs` writes one comment per PR and
  replaces it in a later round.
- Reused: the bundling of both compilers from the speed guard. It moves out of `run.mjs` into `compilers.mjs`, which both
  use.

## Acceptance criteria

- Two equal compilers come out as unchanged.
- A PR known to have made compiling slower comes out as slower.
- A failure of the job neither fails the run nor holds a PR.

## Result

Measured on 2026-12-31 on four cores, 16 programs, CPU time after / before:

| Compared | Factor |
| --- | --- |
| c4135cccca with itself, two runs | 0.996 and 0.991 |
| PR 10503 (c4135cccca, 8310492ec0) | 1.044 |
| PR 10479 (8310492ec0, 599077588c) | 1.054 |

- Two separate processes of the test262 worker per build, which I had used before, gave 1.054 and 0.925 for the same PR
  10503. So both compilers have to share a process.
- 22 small programs alone gave 1.00 for both PRs. The loss is in the programs with a large harness (`propertyHelper.js`,
  `testTypedArray.js`), and those carry most of the time. Hence the choice in `files.txt`.
- A difference up to 2 % is reported as unchanged.
