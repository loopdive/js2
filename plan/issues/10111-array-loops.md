---
id: 10111
title: "Loops over plain arrays ask in every pass what never changes"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [9479, 9872]
---
# #10111 — Loops over plain arrays

## Problem

    for (var i = 1; i <= width; i++) lastX = x[currentRow] = (x0[currentRow] + a * (lastX + x[++nextRow])) * invC;

The arrays are proven to hold numbers (#9872). Each pass still reads the vector and its length out of the array, asks
whether the array has a second part, keeps the position as an f64 and converts it, and boxes a number for a case that never
comes. `separateUsualTurns` (#9479) makes a fast copy of a loop, but only of one that carries an integer through a sum, has
no store in front of a test, and has no branch that writes a variable.

## Implementation Plan

Extend that pass; no second pass that copies loops.

- `analysis/usual-turns.ts`: `workBehindTests` replaces `canStartOver`. A store no longer ends the search: it and what
  reads after it are done behind the last test of the pass, so a pass can be given up at each test as if it had not begun.
  A loop whose variables lead to the position of an element gets a copy too (`keys`), and so does one with branches that
  write variables, or that hold tests of their own.
- `analysis/steady-steps.ts` (new): the reads and tests that answer the same in each pass.
- `passes/usual-turns.ts`: steady steps stand once in front of the copy, behind a first check of the loop condition. A
  position begins as an integer of 31 bits, so that `narrowIntegers` keeps the step to the next one in an i32.
- `analysis/loop-copies.ts`: the budget counts the instructions that a copy really has, not those of the rare branches.
- `classes/proven-array-forms.ts`: that an array has a second part is marked as the rare case in `length` too.

## Acceptance criteria

- The loops of `tests/issue-10111-array-loops.test.ts` answer like Node: positions that are no integers, are negative or
  behind the end, holes, null, one array under two names, stores that a later read of the same pass sees.
- Code quality: one pass and one analysis for all copies of this kind; no new kind of loop copy.
