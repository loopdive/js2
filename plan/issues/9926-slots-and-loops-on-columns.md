---
id: 9926
title: "The passes on slots and loops change a function in its columns"
status: done
completed: 2026-12-27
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

Quality: the edits that two passes need are in `src/ir/packed/edits.ts` (`insertInFront` is also for the groups of
iterations). `batchStringConcat`, one function of 200 lines
with six closures, becomes a class that plans and a short pass. No pass links instructions by hand.

## Acceptance criteria

- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts`, and for Acorn on both backends.
- None of the converted passes causes a reading in an Acorn build. `joinsInSlots` tries its change out and reads the
  function again where it takes back part of it, which Acorn has no case of.
- The optimizer is not slower.

## State

2026-12-27, first half (six passes), on 15f11367e:

- 805 programs with the self-checks on: 0 differ. Acorn: the same module on WasmGC (`85e828dc8592…`) and on linear memory
  (`5874c93be75a…`).
- Acorn build with a counter in `readFunction` (before the merge of 15f11367e): 589,000 instructions are read instead of
  696,000. The passes of this issue cause 5,800 of them instead of 113,000.
- `batchStringConcat` takes 15 ms instead of 52 ms, `slotsToValues` and `plainSlotsToValues` 93 ms instead of 118 ms
  without what they call. The whole build, three processes each, takes 25 to 30 s before and after, which scatters by more.
- Review by a fresh reader: a sum of 6,500 texts overflowed the stack in the first version (the old one failed at
  11,000). It has no such limit now. The same reader compared 20,000 random string functions and found no difference.
