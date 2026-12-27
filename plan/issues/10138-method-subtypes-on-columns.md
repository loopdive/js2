---
id: 10138
title: "Types of values, subtypes of methods and tests of bound methods on Wasm code in columns"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10127]
related: [7682, 8871, 9375, 9963, 10007, 10101, 10127]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10138 — Types of values, subtypes of methods and tests of bound methods on code in columns

Tenth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

Three steps between the fused reads and the state of the realm still take instruction objects: `projectClosedEqref`,
`projectMethodSubtypes` and `fuseBoundTypeTests`. They copy every list with something to change, and most lists have a
block or a test. What an allocation says of its method is known by object identity, which no row can have.

## Implementation Plan

- The program goes into columns behind the fused reads. The three steps change rows in place: `PackedCode.setWord` for
  an operand, `changeParts` for the types of all blocks at once, `rewrite` where rows go.
- `projectClosedEqref` first asks whether a value can come from outside, so that it changes code only once it is sure.
- `record.new` has a field `methodTag`. A copy of an allocation now keeps it. It counts only where the
  constant before the allocation and the type still say the same.
- `projectMethodSubtypes` falls into finding the methods, planning the types and rewriting the guards.
- What a row holds of an operation moves out of `packed-code.ts` into `row-shapes.ts`.
- Acceptance: same bytes in both backends, no slower. Quality: no search index in the three steps.

## Result (2026-12-27)

Same bytes for Acorn, and all of its 2,561 functions hold the same instructions after each of the three steps. Tests of
the three steps and of the fields run on code in columns through `onColumns` (`tests/helpers/neutral-programs.ts`).
