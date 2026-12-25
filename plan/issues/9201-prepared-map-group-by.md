---
id: 9201
title: "Map.groupBy on the Prepared path"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: current
task_type: implementation
area: ir
language_feature: map-statics
goal: ir-full-coverage
related: [7933, 8582]
depends_on: []
# 2026-12-25: one static of a keyed collection in the realm's catalog, which is the list itself; the algorithm is in
# `dynamic-collections.ts`.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #9201 -- Map.groupBy on the Prepared path

## Problem

`Map.groupBy` is refused by name ("Map.groupBy is not reachable on this path yet"). The 14 ES2024 files under
`built-ins/Map/groupBy/` all fail (CI's full IR run of main 3c14229844, and measured on main 28c6ba0ef8, 2026-12-25).

## Implementation Plan

- `KeyedCollection` (`src/shared/contracts/keyed-collections.ts`) gets `statics`, the methods of the constructor; Map's
  one is `groupBy`. `collectionRows` of the catalog makes their rows, in the way it makes the prototype's.
- `mapGroupBy` (`dynamic-collections.ts`) is the `groupBy` step #8582 wrote for `Object.groupBy`, with a Map as its
  `Groups` (whose `find` now also answers how to store a new group, so one lookup serves both): the key is `canonicalKey`, find and add are the realm's entry storage, so a replaced
  `Map.prototype.set` is not called (§24.1.2.1).
- A program that reads the name holds the Array family, as each group is an array (`reserveImplicitFamilies`).

Acceptance: the 14 files pass; no file loses its pass; no second grouping loop; a program without `groupBy` compiles to
the same bytes.

## Result

Measured 2026-12-25 on main 41d010ca37 with this change, IR path, standalone:

- `built-ins/Map/groupBy` 14 of 14 (before: 0) and `built-ins/Object/groupBy` 14 of 14.
- The 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes as on main.
- `tests/issue-9201.test.ts` compares order, keys (-0, NaN, objects), errors and the closing of the iterator with node.
- A static found in the list of `Reflect.ownKeys(Map)` runs when called, where it stopped the program before
  (`tests/issue-8547-prepared-own-keys-of-builtins.test.ts`).
- `heldBuiltinRungs` had reached its size limit: the rungs of the TypedArrays and of the keyed collections are functions
  of their own now (`typedArrayRungs`, `collectionRungs`), beside `bufferRungs`.
