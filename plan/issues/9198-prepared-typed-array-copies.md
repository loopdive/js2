---
id: 9198
title: "Prepared path: toReversed, toSorted and with of a TypedArray"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2023
goal: ir-full-coverage
sprint: current
related: [8580, 8122, 8098]
---

# #9198 — The copying methods of a TypedArray

## Problem

`%TypedArray%.prototype`'s `toReversed`, `toSorted` and `with` stopped at run time after the check of their receiver
("%TypedArray%.prototype.with on a TypedArray"). 26 ES2023 files of test262 failed for it on main 28c6ba0ef (census of
2026-12-25).

## Implementation Plan

All three answer a TypedArray of the receiver's own element type, whatever its species (TypedArrayCreateSameType).

- `ofSameType` (`dynamic-typed-array-elements.ts`) makes that TypedArray. TypedArraySpeciesCreate's fallback asks it too.
- `toReversedOf` (`dynamic-array-copies.ts`) is one algorithm for an Array and a TypedArray. The two differ in their
  `CopyTarget`: how the copy is made and how an element is written.
- `toSorted` is `sortOf` with a third way to answer (`inSameType`, `dynamic-array-sort.ts`).
- `with` stands beside `slice` (`dynamic-typed-array-copies.ts`): both arguments are converted before the index is tested
  against the length the receiver has by then.
- With them every method of the prototype has its algorithm. The table becomes a complete record and the branch for a
  method the realm does not model goes.

Acceptance criteria: the 26 files pass, none of the neighbouring files is lost, no second copy of `toReversed` or sort.

## Result

The 26 files pass. Tests: `tests/issue-9198-typed-array-copies.test.ts`.
