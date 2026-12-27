---
id: 9972
title: "Loops over groups of passes are put into a function in its columns"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9926, 9958, 8394, 8495]
assignee: "ttraenkler/claude-loops-inlining"
---

# #9972 — Loops over groups of passes are put into a function in its columns

A child of [9375](9375-rebuild-only-what-changed.md), and the last part of [9926](9926-slots-and-loops-on-columns.md).

## Problem

`unrollAndJam` and `widenLoops` answer new objects for a function in which they group the passes of a loop. The next pass
reads that whole function into columns again, although only one loop is new.

## Implementation Plan

- **`iteration-groups.ts`**: `groupIterations` takes two functions. `planOf` asks the analyses about each `for.loop`, all
  before the columns change. `groupOf` builds the loop over groups. `insertInFront`, which `usualTurns` already uses, puts
  it in front of the old loop, so only the new loop is read into columns.
- **`unroll-and-jam.ts`, `widen-loops.ts`**: new values and slots come from the packed function.
- The new loop itself is still built from objects: the proofs (`loop-dependence.ts`, `side-by-side-loop.ts`) speak about
  instructions as objects, and `RenamedCopy` is shared with the loops divided among threads.

Acceptance: the 805 programs of `scripts/prepared-byte-identity.mts`, Acorn on both backends and the programs in the tests
of 8394 and 8495 give the same bytes.

## Result

All of these give the same bytes as main (2026-12-27): 805 programs, Acorn, and the 108 programs that the tests of 8394 and
8495 compile, which are the ones that group loops.
