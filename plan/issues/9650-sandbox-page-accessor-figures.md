---
id: 9650
title: "The sandbox page shows every kind of accessor, with times"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
language_feature: modules
goal: npm-library-support
depends_on: [9505, 9512, 9530, 9591]
---

# #9650: accessor figures on `/demos/module-sandbox/`

The page says that a getter of a class is still a call. That is no longer so: getters (#9512), private fields (#9530) and
elements of lists (#9591) go into the code that reads them.

## Implementation Plan

- `accessors/store.js` and `accessors/reader.js`: one loop for each kind of accessor, in a module of its own, so that the
  page's program stays as short as it is.
- `scripts/module-sandbox/`: `compile.mts` describes a program (sources, entry, exports) and compiles both; the timing
  in `builds.js` is one function for both. The build fails if a loop calls an accessor, and
  `tests/issue-9505-module-sandbox.test.ts` runs the committed module.
- The page gets a table with cold and warm times, and the sentence on class getters goes.

## Result

Node 22.24, median of nine fresh processes, 2026-12-26. One read in a loop over 1,000 amounts of another file:

| Accessor | JavaScript | Merged module |
| --- | --- | --- |
| Element of a typed array | 0.64 ns | 0.65 ns |
| Element of a list | 0.71 ns | 2.8 ns |
| Getter of a class | 1.0 ns | 2.6 ns |
| Getter of a private field | 1.3 ns | 2.6 ns |

The getters are read from objects in a list, whose element takes most of the time.

## Not done

- The access of a list element tests what the list is, its bounds and whether it has other keys, on every read.
