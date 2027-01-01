---
id: 11009
title: "A loop of three turns sets up everything anew in each of them"
status: done
created: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: loops
goal: performance
related: [11006, 8394]
layer-budget-allow-middle:
  count: 37
  reason: "2027-01-01: a new pass that writes out short loops; it reuses the counting, copying and budget code there is, and no other pass does this"
---
# #11009 — Short loops

## Problem

    for (let dx = -1; dx <= 1; dx++) if (dx || dy) c += g[(y + dy + n) % n][(x + dx + n) % n];

Each turn finds the row with a remainder, asks whether it is there, casts it and reads where its elements are, though all
three turns use the same row. What moves work out of loops leaves that alone: the work stands behind the test of `dx`.

Measured on 2027-01-01, Node 22, ms per run of ten steps on 128 x 128 cells: V8 4.1, WasmGC 7.9, linear memory 11.8. With
the three turns written out by hand, 6.6 and 7.1. With the loop over `dy` written out too, 8.7 on WasmGC: too many values
are alive at a time.

## Implementation Plan

- `passes/unroll-short-loops.ts` (new): an innermost counted loop of one to four turns becomes its turns, one after the
  other, if only its condition ends it. The passes behind it share what the turns have in common and fold the tests of the
  counter. It asks `countedLoopOf`, `onlyCounts` and `plansFor` which exist, and a `CopyBudget` limits the growth.
- `analysis/loop-copies.ts`: `SecondCopy` moves here from `passes/checked-loop-copies.ts`, as both passes copy with it.
- `prepared-program/function-passes.ts`: the pass runs when counters are known to be int32s, behind what
  groups iterations of longer loops. Not in compact builds.

## Result

| ms per run | V8 | WasmGC | linear memory |
| --- | --- | --- | --- |
| game of life | 4.1 | 7.9 → 6.6 | 11.8 → 7.1 |

The review found a loop that was refused because its body reads what the condition computed, and the tests of #9050 one
whose objects lost their allocation sites. Both are repaired and tested.

Its module grows by 1.5 %. The programs without such a loop keep their bytes.
