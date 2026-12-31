---
id: 9706
title: "The npm suites get random bits, and react-dom compiles as one module"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: npm-library-support
related: [9596, 9387, 9613]
---

# #9706: the npm suites get random bits, and react-dom compiles as one module

## Problem

Two rows of the npm page fail because of the measurement (run 12-26, PR 9481):

1. **uuid 27/75, hono 222/324.** Since #9387 `crypto.getRandomValues` and `Math.random` ask the embedder for
   `env.__random_bits`. The suites' embedder did not have it: "standalone binary retained 1 host import(s):
   env.__random_bits" for six files of uuid and four of hono.
2. **react-dom 0.** Its suite asks for `packageLinking: "separate"` to keep compiled packages between batches. The IR
   path compiles packages into the one module and refuses the option.

## Implementation Plan

- `tests/dogfood/upstream-embedder.mjs`: `EMBEDDER_RANDOM` beside the clocks, answered by `createRandomHost()`, the
  function that js2's own hosts use.
- `react-dom-upstream-suite.mjs`, `upstream-suite-compile-worker.mjs`: remove `DOGFOOD_PACKAGE_CACHE_DIR`. react-dom was
  its only user.

## Acceptance criteria

- A suite that calls `crypto.getRandomValues` runs (`tests/dogfood/upstream-standalone-lane.test.ts`).
- No file of uuid stops at `env.__random_bits`.
- react-dom's modules are compiled instead of refused.
- Quality: no second random source, no option without a user.

## Result

- uuid: 75 of 75 (27 before), ten of ten files valid, own run 2026-12-26 on this branch.
- react-dom: one batch of the client and one of each server renderer compile and validate (92 to 196 s, 8.3 MB). Its
  tests still do not run: the generated entry lacks the numeric test exports of the standalone lane
  (`standaloneHarnessExports`), and the tests need a `document`. That is its own issue.
