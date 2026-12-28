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
- `analysis/usual-arms.ts`, `analysis/speculation.ts`: an arm that throws or ends the program is the rare one, and the tests
  for undefined and for the shape of an object may run in front of the loop.
- `classes/proven-array-forms.ts`: that an array has a second part is marked as the rare case in `length` too.

## Acceptance criteria

- The loops of `tests/issue-10111-array-loops.test.ts` answer like Node: positions that are no integers, are negative or
  behind the end, holes, null, one array under two names, stores that a later read of the same pass sees.
- Code quality: one pass and one analysis for all copies of this kind; no new kind of loop copy.

## Results

Milliseconds per run (minimum), WasmGC, Node 22, 2026-12-27, Octane's programs, main f044b0e13f without and with this change:

| Program | main | branch |
| --- | --- | --- |
| navier-stokes | 7.41 | 4.68 |
| crypto | 5.27 | 5.17 |
| deltablue, richards, raytrace, splay, regexp, earley-boyer | | no difference beyond the noise |

Modules grow by at most 6 % (navier-stokes: 218,549 to 231,565 bytes), and most stay the same.

Checked: 20 kinds of loops and 60 random ones in `tests/issue-10111-array-loops.test.ts`; about 700 more random loops once,
all against Node; the loops of #9479.

Left out: a loop that stores in one arm of an `if` that is as usual as the other, and one that makes objects.

## Review by a fresh agent

| Finding | Result |
| --- | --- |
| `b[k] = a[k] + (a.length & 1)` did not compile: a steady answer that the copy tests was used in front of its test | fixed, tested |
| Memory guard of the steady steps, values of steps with tests, conditions and objects without a test | tests added |
| Two tests of #9479 on sums that are no carry were gone | one is back; the other loop has a copy now, for its position |
| `usualTurnsIn` did too much, header out of date | split into `carried-slots.ts`, `usual-arms.ts` and `work-behind-tests.ts` |
| Two ways to choose where a failed test goes; `writesSlot` repeated the effects; two calls for one budget | one `Place`; `effectsOf`; `take` |
| Steady steps of the condition stand in front twice | stays: a later pass removes the second ones, said in the code |
