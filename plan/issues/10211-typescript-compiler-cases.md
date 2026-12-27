---
id: 10211
title: "TypeScript's own compiler test cases run on every refresh of the npm page"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: infrastructure
area: testing
goal: npm-library-support
related: [3994, 9296, 10209]
depends_on: [10209]
---

## Problem

The npm page counts 731 unit tests of small TypeScript helpers. What people know as TypeScript's tests are the cases
under `tests/cases/{compiler,conformance}`: each is compiled, and its errors, output, types and symbols are compared
with the files under `tests/baselines/reference`. The thread for the TypeScript compiler runs them by hand (2026-12-27: all
13,715 runs answer as in Node, 13,690 as the release's files), so nothing notices when one breaks.

## Implementation Plan

`tests/dogfood/typescript-cases/`:

- `program/` is the part of TypeScript's test harness that a case needs, without its file system classes. It is put behind
  the published compiler's text by `program.mjs`, which shares the cutting of `lib/typescript.js` with
  `scripts/typescript-compiler/program.mts` (`compilerText`).
- `cases.mjs` finds the cases, their variations (`// @target: es5, es2015`) and the release's results.
- `part.mjs` runs a share of the cases with one program, in Node or in Wasm; `run.mjs` compiles, starts the shares and
  counts. A run that the same program gets wrong in Node is left out and its number is reported.
- `scripts/generate-npm-compat-report.mjs` stores the counts as `tests.compilerCases`; the card shows them in a row of
  their own, because they are not part of the 731. `_workload` draws this row and the "API check" row.

## Acceptance criteria

- The runner counts in Node what the runner by hand counted: 13,715 runs, 13,690 as the release's files.
- The card has the row, and the reason where the cases could not run (`tests/issue-10067-npm-coverage-view.test.ts`).
- The variations of a case are those of the release (`tests/issue-10211-typescript-cases.test.ts`).
