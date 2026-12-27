---
id: 9925
title: "The steps that narrow integers, and what they ask, work on the columns of a function"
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
