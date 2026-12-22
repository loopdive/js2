---
id: 8507
title: "Object.values and Object.entries on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: object-statics
goal: ir-full-coverage
related: [8370, 8399, 8501]
depends_on: [8370]
# 2026-12-22: two entries at the end of NATIVE_OBJECT_STATICS and their place in the selector filter (#8507). The
# catalog is the list itself; there is nothing to split.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8507 -- Object.values and Object.entries on the Prepared path

## Problem

Both statics (ES2017, §20.1.2.5 and §20.1.2.23) are missing from the realm's native ones (`NATIVE_OBJECT_STATICS`). On
main b8631823f1 every call ends in a run-time trap: `Object.values(o).join()`, `Object.entries(o).length` and
`for (const [k, v] of Object.entries(o))` with "call of a different builtin through a method value",
`Object.entries(o).map(f)` without any name (#8501).

## Implementation Plan

- EnumerableOwnProperties (§7.3.23) is the walk #8370 writes once for a spread, an object rest and `Object.assign`: the
  keys once, then per key its own descriptor and, where that is enumerable, its value. The two statics are that walk
  with one more store, the append to a new array (`appendAt`), so they live in `dynamic-copy-properties.ts`.
- The walk takes the list of keys as a parameter, since these two read string keys only.
- `entries` makes each pair with `arrayOfValues`, the array of a literal.
- A string needs no String object: its enumerable own keys are its indices, so the list walks its code units
  (`forEachCodeUnit`). A spread and `Object.assign` could use the same arm in place of their abort; that is #8334's and
  #8370's text and stays out of here.
- The source scan asks one question in both places that reserve the Array family (`listsOwnProperties`), in place of
  the comparison with `assign` in one of them.
- Quality criterion: no second walk, no realm body, no new selector position (the two rows keep theirs).
- Correctness: a getter that deletes, hides or adds a later key counts as in node; both call forms; no pass of the
  files that use the walk is lost.

## Result

Census pending.

### What still stops by name

- A Proxy whose `ownKeys` trap must run ("call of a Proxy"), and a typed array: the realm lists neither's keys (#8370).
