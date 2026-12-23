---
id: 8580
title: "Array.prototype.toReversed, toSorted, toSpliced and with on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: array-methods
goal: ir-full-coverage
related: [8122, 8512, 8518]
depends_on: [8562]
# 2026-12-22: four names in NATIVE_ARRAY_PROTOTYPE_ALGORITHMS (#8580), with those of #8512, #8518 and #8562 this branch
# stands on. The catalog is the list itself; there is nothing to split. The row of `try-array-shift` (#8512) stands in
# the table of the realm's contracts.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8580 -- Array.prototype.toReversed, toSorted, toSpliced and with on the Prepared path

## Problem

The realm holds the function objects of the four methods, but no algorithm: a call traps. In the full run of main
e5731fa4c2 (2026-12-22) 16 of the 89 test262 files in the four directories pass.

## Implementation Plan

All four answer an ArrayCreate'd copy that owns every index; none reads the species or writes the receiver.

- New module `src/ir/program/dynamic-array-copies.ts`: `copying` (receiver and length), `defineEach` (the loop that
  defines one value per index), and on these toReversed (§23.1.3.33), toSpliced (§23.1.3.35) and with (§23.1.3.39).
- `dynamic-array-splice.ts`: the argument steps splice and toSpliced share become `splicing`; both call it.
- `dynamic-array-sort.ts`: `sortOf` takes how the sorted list is answered (`inPlace` for sort, `inCopy` for toSorted,
  §23.1.3.34). Comparison, collection and merge sort stay one copy.
- `dynamic-number-steps.ts`: `withinLength`, the range check `at` had, now shared with `with`.
- Correctness: agrees with node in `tests/issue-8580.test.ts`; no pass lost; programs without the names keep their bytes.
- Quality: no second sort, no second argument reading of splice, one loop for the defining of elements.

Not here: the same methods of %TypedArray.prototype%, and a String receiver (see the limit below).

## Result

Measured 2026-12-22 on this branch (its base is the head of #8562's branch, 934fc2056a), real harness. "Before" is the
full run of main e5731fa4c2 of the same day.

- The 89 test262 files of the four directories: 16 pass before, 88 after; none loses it. The other one,
  `toSorted/comparefn-not-a-function.js`, holds a BigInt literal the front end refuses.
- Control, every third file of `sort` and `splice` (45): no pass is lost.
- `tests/issue-8580.test.ts` agrees with node.
- Bytes: ten programs without the four names (among them `sort`, `splice` with and without items, methods held as values
  and a TypedArray) are identical to the base.
- Limit: a String receiver aborts by name: a string whose String object is not held, and a `new String(…)`, whose
  characters are own properties the shared element read does not answer.
