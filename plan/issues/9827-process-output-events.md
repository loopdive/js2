---
id: 9827
title: "process.stdout and process.stderr take listeners outside a WASI command"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: npm-library-support
sprint: 79
related: [9468, 9816, 7013]
# 2026-12-26: generated from Node's own files, one line for each; it has 2064 lines on main already and gains none here.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9827 — events of `process.stdout`

## Problem

Outside a WASI command `process.stdout` and `process.stderr` have only `isTTY` and `columns`. jest's prompt calls
`process.stdout.on("resize", …)` and stops there: "on is not a function". The four tests of its `prompt.test.ts` fail with
it (measured 2026-12-26 on main 421c1e7466 with PR 9596).

## Implementation Plan

- `scripts/node-lib/runtime/process.js`: what turns `process` into an emitter at its first listener does the same for an
  output. The functions take the object from `this`.
- `src/node-library/module-files.ts`: the outputs have the methods of an emitter that the program reads. The library's
  cut then keeps `events` out of a program that only asks `process.stdout.isTTY`. A first version that always loaded
  `events` made such a program 3.75 MB instead of 0.45 MB, and its compile 38 seconds instead of 5.
- `src/node-library/generated/node-files.ts` is written again by `scripts/build-node-library.mts`.

Quality: one mechanism for three objects, none of its own for streams.

Acceptance criteria: `tests/issue-9827-process-output-events.test.ts`, and jest's `prompt.test.ts` 4 of 4.

## Result

jest's prompt passes 4 of 4. A program that only asks `isTTY` has 0.51 MB.

## Left open

These outputs still write nothing: `write` throws and says so. #11053 took `getColorDepth` and `hasColors` away.
