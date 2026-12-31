---
id: 10721
title: "The search for equal code arms compares only arms that can repeat"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
goal: ci-hardening
related: [9564, 10690]
---

# The search for equal code arms compares only arms that can repeat

## Problem

The test262 runs of the merge queue took 902 to 928 runner-minutes on 2026-12-31 until 09:00Z, and 933 to 1,010 from
10:50Z on. A bisection over the merges in between, with 39 test262 files compiled by two workers of each commit at the
same time, gives the CPU time against `556b8f00c2`:

| main at | time |
| --- | --- |
| `21720db28b` | 1.00 |
| `38734758aa` | 1.00 |
| `c12bae162a` (PR 10445, #9564) | 1.12 |
| `6005c25b56` | 1.12 |

The step `shareArms` writes the code of every movable `if` arm as a text to compare it, also of arms nested in others,
and again in each round. Nearly all of these arms occur once.

## Implementation Plan

In `src/wasm/physical/shared-arms.ts`:

- `findArms` already walks the lists from the inside out for their sizes. In the same walk it mixes the numbers of the
  operations and the shapes of the nested lists into one number per list. Arms with the same text have the same shape:
  the text names every operation in the same order.
- `repeatedArms` counts the shapes of the module and keeps the arms that can save `SMALLEST_SAVING` together. Two
  different arms with one shape only cost a comparison. Each round counts anew, because sharing makes more arms equal.
- The condition for a saving exists once (`savesEnough`).

## Acceptance criteria

- The emitted code does not change.
- Compiling the 39 files takes at least 5 % less CPU time than main.

## Result

Local measurement on 2026-12-31, main against this change, two workers of each at the same time:

- 39 test262 files: 112.4 and 112.1 s -> 103.5 and 102.6 s of CPU time (-8 %).
- Acorn, Octane regexp, earley-boyer and richards for `standalone`: the same bytes before and after.
- Not compared: Octane regexp on linear memory. Both compiles ran out of memory on the test machine, side by side.
