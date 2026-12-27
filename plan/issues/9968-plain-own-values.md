---
id: 9968
title: "`Object.values` looks every property up three times, and `for…of` searches an array for its iterator and length"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: Object.values
goal: performance
related: [9332, 9590, 9895, 9912]
---

# #9968 — `Object.values` and `for…of` over plain arrays

## Problem

A walk over a syntax tree by `for (const v of Object.values(node)) for (const c of Array.isArray(v) ? v : [v]) …` took
70 to 80 ms for the tree of Acorn's own text, longer than the parse without a wrapper (V8, Prepared path, main
eb07acfab, 2026-12-27). A small tree of 2,089 nodes shows where it goes, by profile:

- `Object.values`, 38 %: the names go into an array, then each name is searched twice, for its attributes and by a
  [[Get]].
- `for…of`: the array's own table is searched for `@@iterator`, which only an array with more than its `length` can
  hold, and each step searches the array for `length` and converts what it finds.

## Implementation Plan

- `js.object.try-own-values` (`src/runtime/wasmgc/values/plain-own-values.ts`): for a plain object that lost no property
  and holds only enumerable data properties under names, one pass over the table puts each value at the number its entry
  was created by. Reading those runs no code. Everything else answers null before any change, and the specified steps
  run.
- What it shares with the quick for-in (#9332), the test for a plain object and the scan over its entries, moves to
  `plain-own-entries.ts`.
- The front of `pop` and `shift` that asks the realm first (`unlessRemovedByRealm`) becomes `unlessAnsweredByRealm`, for
  `Object.values` too.
- `js.object.try-read-symbol-method` passes over the table of an array whose only property is `length`.
- A step of the default array iterator asks a dense array for its length by `js.object.dense-length` (#9074).
- All bodies are neutral, so WasmGC and linear memory get the same change.

Acceptance: same answers as Node on both backends for getters that change the object, index keys, Symbols, properties
that are not enumerable, deleted ones, proxies, changed iterators; no second copy of the test for a plain object.

## Result

V8 (Node 25), best of 12 or the median of 20 rounds, one container, 2026-12-27, before and after in turn:

| ms | before | after |
| --- | --- | --- |
| the small tree, ten walks by `Object.values` and `for…of` | 32 | 16 |
| the small tree, ten walks by `Object.values` and index loops | 18 | 8 |
| Acorn's own tree, one walk | 77 | 48 |

The walk of Acorn's tree now spends about two thirds of its time on something else: the first read of a compact record
by a list operation builds its property table. That is a step of its own.

Tests: `tests/issue-9968-plain-own-values.test.ts`.
