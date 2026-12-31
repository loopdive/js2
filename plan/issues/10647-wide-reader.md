---
id: 10647
title: Reuse checked wide rows and table positions before the full property lookup
status: done
completed: 2026-12-30
sprint: current
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [9685, 10353, 10549, 10556, 10590, 10644]
---

## Problem

The wide reader enters the general helper to try even a previously used
row. The table shortcut also leaves after one collision, and appending
a known slot selects its representation twice. Recover the runtime part
of the native TypeScript 418 experiment while preserving newer collection
and prototype checks. The recorded program did not use field training.

## Implementation Plan

- In `src/backend/wasmgc/program/literal-field-tests.ts` share key matching
  with `src/backend/wasmgc/program/wide-record-tables.ts`. On collision try
  one more bucket using the same probe sequence. Check the descriptor once.
- Move the two existing row probes up in
  `src/backend/wasmgc/program/wide-record-key-reads.ts`. Share them with
  `src/backend/wasmgc/program/wide-record-key-writes.ts` through
  `src/backend/wasmgc/program/wide-record-places.ts`. Validate the row
  against the current keys. Read the value from the actual receiver.
- In `src/backend/wasmgc/program/wide-record-values.ts` use the slot and
  storage selected during append. Leave the existing growth policy intact.
- Exercise collisions, accessors, deletes, unusual keys, changed receivers
  and collections in `tests/issue-10353-wide-prototype-reads.test.ts`
  and `tests/issue-9685-fixed-record-fields.test.ts`. Count calls to the
  general helper and retain the intentionally wrong hash test.

## Scope of the evidence

These checks establish which path executes and compare its output with
JavaScript. The full 418 benchmark combines multiple changes. It cannot
attribute any time or size difference to these probes alone.

On 7c947d44 all 19 cases in the two suites passed with one worker on
Node 25.9.0. The type checker, Biome and Prettier also passed. The proxy
walk patch for 10556 applies after this change without conflict.
