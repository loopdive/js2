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
| The object at a path such as `DataView.prototype` is put together once, and no longer for each read that asks for it | `BuiltIns.#object` in `built-ins.ts` asks `madeAt`, which the flow has already |
| `await` hands on an object which need not have a `then`, or one that can be called | `settled` in `program-flow.ts` |

- They have no elements in the analysis, and the buffers of all views are in one place already (`BuiltIns.buffers`). So
  only what the file itself does to one of these objects counts for all: a property it stores or deletes, a prototype it
  sets. The types get wider there, not wrong.
- The third row is an older gap, which the first row would have opened wide. An object of the analysis that some code
  gives a `then` was taken to have one always.

### Acceptance criteria

- The analysis of `dataview.js` takes as long as before #9765, and that of other files no longer than on main.
- What the flow states about buffers and views is still true when the program runs.
- Programs without them keep their bytes.
- Code quality: a property of the constructor's entry, and no second way to make or to find an object.

## Result

- The analysis of `dataview.js` takes 0.7 s instead of 31 s on main (3.1 s before #9765 and 2.9 s now with the profiler
  on). With the second change alone it is about as slow as on main.
- 225 files of Test262 (all of `staging/sm` about typed arrays and buffers, all of its `extensions`, and the 60 largest
  about methods of DataView and typed arrays), analysed once each: 13.4 s instead of 46.0 s on main. An earlier run, at
  another speed of the machine, had 19.1 s for the version before #9765 and 18.5 s for this change.
- Acorn's module, median of ten runs: 1,400 ms instead of 1,670 on main, by the second change.
- Two tests in `tests/issue-9445-analysis-ends.test.ts` count calls: 300 objects in one variable, for each of the two
  kinds. Both fail on main.
- `typed-buffer-with-then` in the programs of `tests/issue-8869-object-flow.test.ts`: on main the flow states two types
  there which the run contradicts. `tests/issue-9849-objects-with-and-without-then.test.ts` runs such programs. The first
  one prints `NaN` on main, for an object that is added to itself.
- `typed-several-views` has views with properties, prototypes and a subclass. What the flow states of them is true.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as on main 611d14cef1.

## Review

A fresh reader found the gap in `settled`: with the first version of this change, two programs that main compiles
rightly gave a wrong answer or a trap. It also found that `BuiltIns` kept a second list of objects, and two sentences
here that were not true. All of that is repaired.

## Not done

- 300 typed arrays in one variable still need about 333,000 calls and 5.7 s (the reader's measurement), and dates grow the
  same way. No file among the 225 does that. With one object for each kind of typed array it would take 44 ms.
- Types that get wider: where a file gives two views prototypes of its own with a member of the same name, or copies an
  unknown object into one with `Object.assign`, the reads of all views are affected.
