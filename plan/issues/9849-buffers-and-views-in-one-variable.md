---
id: 9849
title: "IR: a file with hundreds of DataViews in one variable is analysed as fast as before #9765"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
goal: ir-full-coverage
related: [9765, 9554, 8869]
assignee: "ttraenkler/number-loops"
origin: "Reported by the thread that works on the realm tests of `staging`, on 2026-12-26."
---

# #9849 — hundreds of buffers and views in one variable

## Problem

Since #9765 (PR 9568) the object flow knows what a buffer and a view are. Compiling and running
`staging/sm/extensions/dataview.js` of Test262 takes 177 s with it, and took 46 s without (measured by the reporter).
The file puts a new DataView into the same variable about 250 times, and calls about 1000 methods on it. The flow has
an object for each `new`, so it looked up and ran each method in 250 objects, in every round.

## Implementation Plan

| Change | Where |
| --- | --- |
| One object of the analysis stands for all DataViews, one for all ArrayBuffers and one for all SharedArrayBuffers | `isOneForAll` in `src/ir/analysis/object-flow/built-ins/constructors.ts`, set in `buffers-and-views.ts`, asked by `BuiltIns.make` |
| The object at a path such as `DataView.prototype` is made once, and no longer put together for each read that asks for it | `BuiltIns.#object` in `built-ins.ts` |

- Nothing that the flow knows sets two of these objects apart: they have no elements there, and the buffers of all views
  are in one place already (`BuiltIns.buffers`). Only a property that the file itself stores in one shows in all.
- Typed arrays stay apart, because each kind has its own elements and prototype.

### Acceptance criteria

- The analysis of `dataview.js` takes as long as before #9765, and that of other files no longer than on main.
- What the flow states about buffers and views is still true when the program runs.
- Programs without them keep their bytes.
- Code quality: a property of the constructor's entry, and no second way to make an object.

## Result

- The analysis of `dataview.js`, with the profiler on: 3.1 s before #9765, 2.9 s now. With the second change alone it is
  about 40 s.
- 225 files of Test262 (all of `staging/sm` about typed arrays and buffers, all of its `extensions`, and the 60 largest
  about methods of DataView and typed arrays), analysed once each: 19.1 s before #9765, 54.4 s on main, 18.5 s now.
- Acorn's module, median of ten runs: 1,470 ms instead of 1,740 on main, by the second change.
- Two tests in `tests/issue-9445-analysis-ends.test.ts` count calls: 300 objects in one variable, for each of the two
  kinds. Both fail on main.
- `typed-several-views` in the programs of `tests/issue-8869-object-flow.test.ts` has views with properties, prototypes
  and a subclass. What the flow states of them is true in the run.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes (compared with main 59b09226d3).
