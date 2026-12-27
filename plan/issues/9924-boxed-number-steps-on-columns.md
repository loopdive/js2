---
id: 9924
title: "The steps on boxed numbers and type tests work on the columns of a function"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9853, 9868, 9908, 9925]
assignee: "ttraenkler/claude-packed-boxes"
---

# #9924 — The steps on boxed numbers and type tests work on the columns of a function

A child of [9375](9375-rebuild-only-what-changed.md), on top of [9908](9908-shared-columns.md): piece 5 of moving the
compiler's functions into one shared buffer.

## Problem

The steps that keep numbers out of boxes, and those that fold type tests, read and write instruction objects. For each of
them a function was made into objects and read into columns again behind it, and each had closures and maps that no other
C-like language could take over. Acorn, second build in a process, profile of 2026-12-27 on 15f11367e: 1.8 to 2.1 s with
all that they call.

## Implementation Plan

1. Foundation (`src/ir/packed`): a number for what an instruction does (`operations.ts`, a column of the fixed parts), all
   rows in program order as one list (`inOrder`), an operand and a nested buffer by its place, a writer that can take an
   instruction out again, a row around buffers that are there (`addAround`), a renaming of the whole function
   (`renameEverywhere`, which was private in `constant-fold.ts`).
2. The steps, each in two parts. First it reads, on the shared reading of the function, and decides whether there is
   anything to do. Only then it changes the columns in place (`onPacked`), since the reading is gone from there on:
   `forward-boxed-numbers`, `sink-boxed-numbers`, `split-numbers` with `number-parts`, `unwrap-numbers`,
   `project-conversion`, `fold-into-arms`, `split-tested-values`, `branch-on-operands`, the folding of type tests
   (`dynamic-value-chains`, `prepared-value-flow`) and the calls of guessed versions (`guess-parameters`).
3. What they ask reads columns: `number-homes`, `tested-numbers`, `parameter-guesses`, `prepared-call-effects`.
4. `movableBranch`, which walked lists of objects for two steps, becomes `MovableBranches` on columns.

New values are made in the order of before, or the bytes would change.

Quality: walks are loops over rows, state is an array by value where values are dense, and no step has a second version for
objects.

## Acceptance criteria

- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts` and for Acorn.
- The steps take less time than before; the whole build is not slower.
- No walk over instruction objects is left in the steps, except for those named below.

## Result

- All 805 programs give the same bytes (780 compile, the others are refused or fail as before). Acorn too. The functions
  behind the middle end are the same as well, places in the source included. One field differs: a function without
  slots has no list of slots, where 42 had an empty one.
- Profile of Acorn, two each, seconds with all that is called: 2.1 and 1.8 before, 1.25 and 1.35 after.

  | Step | Before | After |
  | --- | --- | --- |
  | guessed parameters, with their value flow | 0.45, 0.42 | 0.29, 0.30 |
  | folded type tests, with their value flow | 0.49, 0.37 | 0.34, 0.36 |
  | projected conversions | 0.45, 0.38 | 0.28, 0.33 |
  | split numbers | 0.18, 0.12 | 0.07, 0.07 |
  | forwarded boxes | 0.17, 0.16 | 0.04, 0.05 |
  | branches on operands | 0.13, 0.09 | 0.06, 0.07 |
  | tested values in slots | 0.12, 0.11 | 0.08, 0.10 |
  | sunk boxes | 0.08, 0.07 | 0.02, 0.03 |
  | operators in arms | 0.08, 0.07 | 0.04, 0.04 |

- The whole build of Acorn, three processes each: 30.3, 31.0, 29.0 s before, 32.0, 28.8, 29.5 s after. The gain is
  smaller than what one build differs from the next.
- The steps have about 60 % more lines: a place in a column takes more words than a field, and what was a closure
  over maps is a class with named state.

Left on objects:

- `function-versions.ts` builds whole new functions out of others (0.001 s).
- `passedKinds` in `guess-parameters.ts` also reads the states of suspended functions, which are no part of the columns.
- The kind graph and the facts on a path in `prepared-value-flow.ts` are maps and closures (0.29 s of their own). They are
  not about instructions, and a table for them is a change of its own.
- `joins-in-slots.ts` belongs to the piece about slots. It only passes the reading on now.
