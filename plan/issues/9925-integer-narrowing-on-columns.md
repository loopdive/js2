---
id: 9925
title: "The steps that narrow integers, and what they ask, work on the columns of a function"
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
related: [9375, 9853, 9868, 9908, 8891, 8964]
assignee: "ttraenkler/claude-packed-integers"
---

# #9925 — Integer narrowing on the columns of a function

A child of [9375](9375-rebuild-only-what-changed.md), on top of [9908](9908-shared-columns.md): piece 4 of moving the
compiler's functions into one shared buffer.

## Problem

Acorn, second build in a process, profile of 2026-12-27 on 1fd53519a (33 s on this machine): the number steps and what
they ask take about 1.4 s. They read and write objects, so a function is made into objects for them and read into columns
again behind each one.

| Part | Seconds |
| --- | --- |
| `ProgramRanges` (what globals, arguments and results can be) | 0.65 |
| `widenIntegers`, with its ranges (0.22) | 0.40 |
| `narrowIntegers`, with its ranges (0.10) | 0.32 |
| of these: `computeSlotSsa`, 0.20 of it for one question (`hidesSlotUses`) | 0.35 |
| of these: `FunctionZeros` | 0.24 |
| `mathOfIntegers`, `divideIntegers`, `convertIndexes` | 0.08 |

## Implementation Plan

1. Foundation (`src/ir/packed`): a new instruction can be put into a buffer as an object (`BufferWriter.push`), a writer
   can go on behind a buffer that is there, an instruction can get operands (`replaceInstruction`), another fixed part
   (`recastInstruction`), other operands (`mapOperands`) and other values of its arms (`mapArmValues`). `PackedNewValues`
   is `NewValues` for a function that is changed in place. `cleanUp` takes any change, so that a step and the clean-up
   behind it share a reading.
2. The steps `integer-math`, `divide-integers`, `narrow-integers`, `widen-integers`, `convert-indexes`, `check-proofs`
   change a function in place.
3. What they ask reads columns: what a fixed part is (kind, operator, slot, constant) becomes a table of numbers beside its
   flags, and definitions, uses, words, wide values, zeros and ranges are arrays by value.

A step asks its questions before it changes anything, since a question may look at an instruction that is changed already.

Quality: no second way to make a value or to rewrite a buffer; the object versions go where nobody uses them any more.

## Acceptance criteria

- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts` and for Acorn.
- The number steps take less time than before; the whole build is not slower.

## Result (2026-12-27)

Base: 382cf9193 (piece 9921). Same bytes for the 805 programs,
with and without the checks of proofs (which change 340 of them), and for Acorn. The same functions for 1,850 groups of
three random functions and the same ranges for 15,000 random loops.

Acorn, profile of the second build in a process, median of three processes each, base and change running side by side on
a busy machine:

| Step, with what it asks | Before | After |
| --- | --- | --- |
| `ProgramRanges` | 0.84 s | 0.57 s |
| `widenIntegers` | 0.53 s | 0.30 s |
| `narrowIntegers` | 0.42 s | 0.24 s |
| `mathOfIntegers`, `divideIntegers`, `convertIndexes` | 0.11 s | 0.05 s |
| Together | 1.90 s | 1.16 s |
| Whole second build | 39.9 s (37.8 to 43.4) | 38.7 s (37.6 to 43.6) |

The gain of the whole build is within the noise.

- What an instruction is has one number, `operation()` of [9924](9924-boxed-number-steps-on-columns.md); `Kind` and `Op` in
  `packed/codes.ts` are those numbers as constants.
- `Definitions` is a copy, so a step may ask it while it rewrites. `Users` holds rows, so `onPacked` forgets it with the reading.
- How often a loop variable grows decides whether its range is widened, so the order of the steps in `value-ranges.ts` and
  the round in which a constant is known are a part of the output. The 805 programs do not show a change there; random
  loops do. The steps here are in the order that main has had since 9908.
- A step that still works on objects asks `instructionsUsing(fn)` for the users of a value.

After merging main of 2026-12-27 06:30 UTC and pieces 9921 and 9930 (b64df0540), everything above was compared with b64df0540
again: same bytes, and the same ranges for 10,000 random loops and 800 groups of random functions.
