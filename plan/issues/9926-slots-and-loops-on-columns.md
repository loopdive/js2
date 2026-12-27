---
id: 9926
title: "The passes on slots and loops change a function in its columns"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9908, 9927]
assignee: "ttraenkler/claude-loops-inlining"
---

# #9926 — The passes on slots and loops change a function in its columns

A child of [9375](9375-rebuild-only-what-changed.md), on top of [9908](9908-functions-on-shared-columns.md).

## Problem

A pass that answers new objects makes the next one read the function into columns again. Measured on an Acorn build
(base 1fd53519a, 2026-12-27, a counter in `readFunction` by the pass that made the function): 2,077 readings of
696,000 instructions. 152,000 of them follow a pass of this issue or of [9927](9927-inlining-on-columns.md):
`slotsToValues` 47,800, `plainSlotsToValues` 42,800, `batchStringConcat` 22,200, `scalarizeRecords` 10,800,
`readFlatStrings` 10,400. The others change nothing in Acorn.

## Implementation Plan

- Each pass finds out what to do from the function as it is, and then changes the columns with `onPacked`. A pass that
  finds nothing does not touch them.
- Now: `slots-to-values`, `constant-slots`, `joins-in-slots`, `search-in-runs`, `usual-turns`, `batch-string-concat`.
- Later, as open pull requests change the same files: `iteration-groups`, `unroll-and-jam`, `widen-loops` (after 9660 and
  9633), `hoist-invariants`, `read-flat-strings` (after 9684).
- Analyses such as `slotSsaOf` still answer objects. They belong to the foundation.

Quality: the edits that two passes need are in `src/ir/packed/edits.ts`. `batchStringConcat`, one function of 200 lines
with six closures, becomes a class that plans and a short pass. No pass links instructions by hand.

## Acceptance criteria

- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts`, and for Acorn on both backends.
- None of the converted passes causes a reading.
- The optimizer is not slower.
