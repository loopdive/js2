---
id: 8562
title: "Array.prototype.findLast and findLastIndex on the Prepared path"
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
related: [8098, 8512, 8518]
depends_on: [8518]
# 2026-12-22: two names in NATIVE_ARRAY_PROTOTYPE_ALGORITHMS (#8562), with those of #8512 and #8518 this branch stands
# on. The catalog is the list itself; there is nothing to split. The row of `try-array-shift` (#8512) stands in the
# table of the realm's contracts.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8562 -- Array.prototype.findLast and findLastIndex on the Prepared path

## Problem

On main e5731fa4c2 (full run of 2026-12-22) 40 of the 48 test262 files of `findLast` and `findLastIndex` do not pass,
32 of them because the realm holds both functions without an algorithm: the call traps without a name.
`%TypedArray.prototype%`'s two abort by name.

## Implementation Plan

- The specification has one algorithm for the four methods, FindViaPredicate (§23.1.3.12.1), with a direction. So has
  `dynamic-array-callback.ts` now: `finding` takes the direction of `dynamic-index-loop.ts` (as `arrayReduce` does) and
  what it answers, the element or the position. `find` and `findLast` share the one answer, `findIndex` and
  `findLastIndex` the other.
- %TypedArray.prototype% gets both over its own elements, as it has `find` and `findIndex`: two rows.
- Quality criterion: no second search loop and no second copy of an answer.
- Correctness: the order of visits and arguments, holes, changes during the search, array-likes, String receivers and
  the errors answer as node. Programs without the two names keep their bytes.

## Result

Measured 2026-12-22 on this branch (base 4f97101982, the head of #8518), real harness. "Before" is the full run of
main e5731fa4c2 of the same day.

- The 48 test262 files of `Array.prototype.findLast` and `findLastIndex`: 8 pass before, 40 after; none loses it.
- The eight others need a resizable ArrayBuffer (6) or `Function(…)` from text (2).
- `tests/issue-8562.test.ts` agrees with node.
- Bytes: seven programs without the two names (`find` and `findIndex`, `sort`, `reverse`, `splice`, methods held as
  values, a TypedArray, plain objects) are identical to the base.
