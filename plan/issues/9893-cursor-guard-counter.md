---
id: 9893
title: "The counter of cursor guards knows bag reads that make a pending function object"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: test
area: tests
goal: dev-velocity
related: [8032, 9471]
---

# #9893: count cursor guards that read a function's bag lazily

## Problem

`tests/issue-8032-prepared-cursor-guard-proofs.test.ts`, "carries a checked skip cursor…", fails on main since the
merge of #9471 (30042ae11a, 2026-12-25; found by a bisection along main's merges): `identity: expected 0 to be greater
than 0`.

The compiled code is right. The test finds the identity guard of a method by the exact instructions of its block.
Since #9471 the read of a closure's bag is a short sequence that first makes the function object where only its
arguments are stored (`src/backend/wasmgc/program/pending-function-objects.ts`). So the block has more than the nine
instructions the test helper asked for, and the helper put no counter in it.

## Implementation Plan

Only `tests/helpers/prepared-wasm-counter.ts` changes: before the comparison, the probe replaces such a sequence by the
plain field read. The counters still go into the original blocks.

Acceptance: the test passes, the fast path is counted, and a forced miss still takes the slow path.

## Result

Both tests of the file pass, and so does `tests/prepared-array-tail-read.test.ts`, the other user of
`instrumentCursorProofs`.
