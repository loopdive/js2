---
id: 9583
title: "Nested IR code is unfolded once for all analyses"
status: in-progress
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [9523, 9544]
---

# Nested IR code is unfolded once for all analyses

## Problem

Measured on 2026-12-25 on the branch of issue 9544 (main `552b9ba5a3`) with Acorn 8.19: 12.7 % of the compile are spent below
`forEachInstrDeep`. The questions behind it come from about a hundred places, and none of them takes more than 0.5 %. Joining two of them ties
unrelated modules together for a gain nobody can measure.

What they have in common is the walk: each one descends into the buffers of every loop, `if` and `try` again.

## Implementation Plan

- `forEachInstrDeep` in `src/ir/core/nodes.ts` keeps, per instruction with buffers, the flat list of what is nested in it (a `WeakMap`, so the
  list goes with the instruction). All callers profit, none changes.
- The question which buffers an instruction has moves out of the large `nodes.ts` into `nested-instrs.ts`, together with the list.
- It holds only if nobody changes an instruction or a buffer after it was walked. Checked with a build that unfolds again on every walk and
  throws at a difference.
- Acceptance: same bytes for Acorn, three.js and the programs of `scripts/prepared-byte-identity.mts`; less time; memory does not grow.

## Result

Measured on 2026-12-25, Node 25.9, before is the branch of issue 9544:

| | Before | After | Bytes |
| --- | --- | --- | --- |
| Acorn 8.19, below `forEachInstrDeep` (profiles of 4 compiles at the same time) | 17.5 of 129 s | 10.1 of 123 s | the same |
| Acorn 8.19, whole compile (12 pairs at the same time) | 20.4 to 28.8 s | 20.0 to 25.6 s, faster in each pair | the same |
| three.js 0.185 core, whole compile (2 each, in turn) | 161.9, 156.4 s | 160.9, 154.1 s | the same |

The gain on three.js is within the noise. Peak memory: Acorn unchanged, three.js 4.2 and 4.5 GB before, 4.4 and 4.5 GB after.

All 805 programs of `scripts/prepared-byte-identity.mts` give the same line. The build that unfolds again on every walk found no difference in
them and in Acorn.
