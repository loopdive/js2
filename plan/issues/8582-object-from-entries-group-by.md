---
id: 8582
title: "Object.fromEntries and Object.groupBy on the Prepared path"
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
related: [7933, 8097, 8370]
depends_on: []
# 2026-12-22: two names in the list of the native Object statics (#8582). The catalog is the list itself; there is
# nothing to split.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8582 -- Object.fromEntries and Object.groupBy on the Prepared path

## Problem

Both statics are missing from the realm's native ones, so every call aborts. In the full run of main e5731fa4c2
(2026-12-22) 5 of the 39 test262 files in the two directories pass.

## Implementation Plan

Both build an object from what an iterable yields. New module `src/ir/program/dynamic-iterated-objects.ts`:

- `forEachEntry`: AddEntriesFromIterable (§24.1.1.2), moved out of the Map constructor (`dynamic-collections.ts`), which
  now calls it. `Object.fromEntries` (§20.1.2.7) is that step with a property definition.
- `groupBy`: GroupBy (§7.3.35) over a `Groups` (key conversion, find, add), so that `Map.groupBy` can use it with a Map in
  place of the object. `Object.groupBy` (§20.1.2.13) keeps its groups in an object without a prototype.
- The iteration, and the closing of the iterator where a step throws, is `forEachIterated`.
- `APPENDED_OBJECT_STATICS` in the catalog names the native statics whose selectors stay in place, once for the list of
  native statics and for the selectors.
- The branch stands on main. The open branches of #8370 and #8507 add statics to the same places: whichever merges later
  puts its names into `APPENDED_OBJECT_STATICS`.
- Correctness: agrees with node in `tests/issue-8582.test.ts`; no pass lost; programs without the names keep their bytes.
- Quality: one entry step and one grouping loop, no second iteration.

Not here: `Map.groupBy`, which needs a function object the realm does not have yet.

## Result

Measured 2026-12-22 on main 3639247a26 with this change, real harness. "Before" is the full run of main e5731fa4c2 of
the same day.

- The 39 test262 files of the two directories: 5 pass before, 38 after; none loses it. The other one,
  `Object/groupBy/string.js`, groups the characters of a string, which the shared iteration aborts by name.
- Control, 69 files of `Map`, `WeakMap`, `Set`, `Object.assign` and `Object.entries`: no pass is lost.
- `tests/issue-8582.test.ts` agrees with node.
- Bytes: nine programs without the two names (among them the constructors of `Map`, `Set` and `WeakMap`) are identical.
- Found on the way, not from this change: `["x", "y"].map(function (key, i) { return [key, i * 2]; })` traps on main
  too. The literal of mixed element types gets a typed carrier that the callback's dynamic values do not convert to.
