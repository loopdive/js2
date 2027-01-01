---
id: 10804
title: "Fields with words of 32 bits or few numbers keep a slot for any value"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [10523, 10802]
layer-budget-allow-output:
  count: 14
  reason: "2027-01-01: the choice of the slot weighs three kinds of writes instead of the last one seen"
---

# #10804 — Fields with words of 32 bits or few numbers keep a slot for any value

## Problem

A wide record has slots for numbers only, for fields where a write shows a number (#10523). One such write was enough. In
`tsc` 5.9.3 (writes counted in a compile of main of 2026-12-31 with the open changes of this lane) that chose:

| field | writes | visible numbers | slot | consequence |
|---|---|---|---|---|
| `type` | 96 | 2 small integers | i32 | each object goes to a side table of its own record |
| `flags` | 16 | 4 small integers, 1 float, 1 word | f64 | each read converts to an integer: 11 % of the time with very large types |
| `transformFlags` | 54 | 43 small integers, 3 words | i32 | its flag `1 << 31` does not fit and goes to a side table |

## Implementation Plan

- `usePlaces` in `src/backend/wasmgc/program/wide-record-places.ts` counts what the writes show: small integers, floats, words.
- `expectedKind` beside it decides: no slot for numbers where a word is written, or where fewer than an eighth of the
  writes show a number. `wide-record-expected.ts` asks it.

## Acceptance criteria

- The tests of #10523 hold. A field of each kind gets the slot it should have.
- Code quality: one function decides, and the walk over the code only counts.

## Result

A loop over 1,000 objects that tests `flags`, native, linear memory (2027-01-01, two runs each): with a slot for floats 6.2 to
6.4 ns per object and 9.2 to 9.6 ns through a callback, with one for any value 5.1 to 5.9 ns and 7.7 ns.
`tsc` with this change is not measured yet.
