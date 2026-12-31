---
id: 9650
title: "The sandbox page shows every kind of accessor, with times"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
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

Node 22.24, median of 15 fresh processes, 2026-12-31 on the branch of #9591. One read in a loop over 1,000 amounts of another file:

| Accessor | JavaScript | Merged module |
| --- | --- | --- |
| Element of a typed array | 0.62 ns | 0.62 ns |
| Element of a list | 0.69 ns | 2.5 ns |
| Getter of a class | 0.94 ns | 2.5 ns |
| Getter of a private field | 1.1 ns | 2.5 ns |

The program of the page, a sum over 1,000 payments, warm: JavaScript 1.56 µs, separate modules 1,400 µs, one module with
boxes 1,420 µs, merged 2.14 µs.

The getters are read from objects in a list, whose element takes most of the time.

## Not done

- The access of a list element tests what the list is, its bounds and whether it has other keys, on every read.
