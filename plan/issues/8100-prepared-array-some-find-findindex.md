---
id: 8100
title: "Prepared IR path: register Array.prototype.some, find and findIndex"
status: ready
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8098, 8070]
depends_on: [8098]
---

# #8100 — Array.prototype.some, find and findIndex on the Prepared path

## Problem

#8098 writes the `some`, `find` and `findIndex` algorithms in `dynamic-array-callback.ts` (Array.prototype's, shared
with %TypedArray.prototype%) but registers them for TypedArrays only. Array.prototype lists none of the three in
`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`, so a call through a value of the realm's method is the run-time abort.

Measured 2026-12-17, census `scripts/ir-census/prepared-census.mts --harness real --jobs 1` of all 219
`built-ins/Array/prototype/some/**` files on the #8098 branch (base main 44b62993): 5 pass, 209 fail, 5 compile
errors. 207 of the 209 fail at "call through a value of a built-in the realm cannot call".

## Implementation Plan

- `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS` (`native-realm-catalog.ts`) gains `some`, `find`, `findIndex`;
  `ARRAY_ALGORITHMS` (`dynamic-prototype-methods.ts`) maps each to `arrayCallback(name, arrayLikeElements)`, as
  `every` and `forEach`. No new algorithm: the three `Iteration`s exist.
- Update `tests/issue-3518-native-realm-requirements.test.ts` for the new rows.
- Acceptance: Node agreement on the three over arrays, array-likes and holes; census of `some/**`, `find/**`,
  `findIndex/**` base vs branch with 0 pass lost; ES5 guard (the 1,200-file sample) 0 pass lost, since every program
  that holds the Array family gets the new rows. Code quality: registration only, no second copy of any algorithm.
