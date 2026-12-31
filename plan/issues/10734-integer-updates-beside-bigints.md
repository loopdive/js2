---
id: 10734
title: "`x++` stays an integer in a program with BigInts"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: none
goal: performance
related: [8377, 8378, 9558, 10054, 10710]
---

# #10734 — `x++` beside a BigInt

## Problem

In a program with a BigInt, `x++` of a value of unknown type is ToNumeric (`x * 1`) and then `old - (-1)` (#8377). Both
steps went through an f64 and a new box, also where nothing uses the old value. `x + 1` has had a way for small integers
since #9558. TypeScript's compiler holds BigInts, and its scanner steps `pos++` at each character of the source.

## Implementation Plan

- `src/ir/dynamic/bigint-operators.ts`, `lowerBigIntCarryingUpdate`: `++x` and a discarded `x++` need no ToNumeric of
  their own, as the step converts by itself. `isDiscardedValue` answers that already.
- `src/ir/program/dynamic-numeric-operators.ts`: ToNumeric of a Number is that Number, so its box is handed on.
- The step then has the form that `small-integers.ts` knows, which needs no change.

Acceptance: every kind of value gives node's answer, with the same number of `valueOf` calls. The code has an i32 step and no
`f64.mul`. No new module and no second form of the step.

## Result

Measured on 2026-12-31 on af1d283c65 with `wasm-opt -O3`, both builds in turns in one process, against the same head:

| | before | after |
| --- | --- | --- |
| tsc, scanner alone (two inputs) | 5.8 and 15.2 ms | 5.0 and 12.9 ms |
| tsc, scan, parse and bind of the two large inputs | 204 and 298 ms | 197 and 263 ms |
| tsc's whole checker, 7 programs | 1,104 to 1,115 ms | 1,089 to 1,091 ms |

The answers are the same.
