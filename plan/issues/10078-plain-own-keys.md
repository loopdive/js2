---
id: 10078
title: "`Object.keys` of a plain object takes twice as long as `Object.values`"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: Object.keys
goal: performance
related: [9968, 9991, 10006]
---

# #10078 — The names of a plain object in one pass

## Problem

`Object.values` reads a plain object off its table in one pass (#9968). `Object.keys` still makes the list of all own
keys, sorts it, looks each key up again for its attributes, and appends the names one by one to an array. For an object
of five properties that takes 0.19 µs against 0.08 µs for its values. A compact record also builds its property table for it.

## Implementation Plan

- `buildPlainOwnElements` (`src/runtime/wasmgc/values/plain-own-values.ts`) gets a third kind of list, `"keys"`. It may
  hold getters, since nothing is read. A module's binding stays refused: a question for its attributes can throw.
- `buildPlainOwnList` takes what runs where there is no quick answer: null for the values and entries, the own-key list
  for `js.object.own-enumerable-names`. So no caller changes, and `JSON.stringify` gets the quick list too.
- `compact-record-values.ts` becomes `compact-record-lists.ts`: the names of a record stand in its shape in the order
  of its values, so one function lists either.
- `Object.getOwnPropertyNames` keeps its walk: it also has to know the names a built-in lacks in its storage.

Acceptance: same answers as Node on both backends, also for objects that are changed between two lists; no second copy
of the scan or of the way from a sequence to an array.

## Result

µs per call, objects of five properties unless noted, Node 22, best of 15 rounds, 2026-12-27, before and after in one
process:

| | V8 | standalone | linear |
| --- | --- | --- | --- |
| `Object.keys(o).length` | 0.01 | 0.19 → 0.10 to 0.12 | 0.27 → 0.10 |
| `for (const k of Object.keys(o))` | 0.01 | 0.32 → 0.18 to 0.23 | 0.42 → 0.24 |
| 100 properties | 1.76 | 2.80 → 0.88 to 1.50 | 3.10 → 0.89 |
| 20 index keys (general walk) | 0.35 | 2.7 → 2.3 | 2.5 → 2.6 |

The module of these programs grows by 0.25 %.

Tests: `tests/issue-10078-plain-own-keys.test.ts`, and 180 random programs that change objects between lists agree with
Node (120 on WasmGC, 60 on linear memory).
