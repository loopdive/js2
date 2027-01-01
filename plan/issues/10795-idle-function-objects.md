---
id: 10795
title: "Octane's DeltaBlue: methods that only direct calls run get their integers as such"
status: done
created: 2026-12-31
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions, classes
goal: performance
sprint: current
related: [9045, 8963, 9375, 9173]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 36
  reason: "2027-01-01: whether anything runs a function object is a new question to the object flow, in a module of its own; the filter on bodies that could be emptied is gone"
---

# Octane's DeltaBlue: methods that only direct calls run get their integers as such

## Problem

DeltaBlue takes 0.17 to 0.18 ms per run, V8 0.06 to 0.075 ms (2026-12-31, main 5dd054dc51). `Plan.execute` alone is two fifths of
the gap. It calls `OrderedCollection.at(i)` with a loop counter, yet the index went there as an f64 and was converted back,
with a test that it is an integer.

Numbers go from function to function as words where all callers are known (#8963). Two things hid them here:

- Each sealed function (#9045) has an entry for its function object, which takes any value and calls the body with it. In
  DeltaBlue no such object ever runs: every call is a direct one.
- A body that was copied into all of its callers stays in the program until the end, and passes on what it gets from nobody,
  which is any number (`Plan.constraintAt` calls `at`).

By hand on the finished program the integer index and a better order of the class tests gave 8 to 11 %.

## Implementation Plan

- `classes/idle-objects.ts` (new): whether nothing runs the function object of a function. The object flow knows each caller
  (`functions.callersOf`, as `functions/known-closures.ts` uses it); each has to be a direct call or `new` of
  `sealed-facts.ts`, in every view that lowers its code, and no code outside the file may have the object. A callback, a
  getter, a conversion or a bound function is none of those. The entry then only traps (`liftSealedEntry`,
  `lowerSealedDeclaration`).
- `prepared-program/inlined-bodies.ts`: every function that nothing calls any more loses its body, not only straight lines
  of arithmetic. This replaces the filter `disposable` by the kinds of units that only calls name, and retires the
  allocation sites.
- `classes/sealed-invocations.ts`: a target whose function is empty comes last among the class tests. The last one needs no test.
- The same file no longer takes a later link of an optional chain (`q?.self.plus(3)`) for a direct call: the chain is lowered
  as a whole and runs the function object.
- Quality: no second call graph, and no new fact in the IR.
- Acceptance: the index of such a method is an i32, DeltaBlue gets faster, no other Octane program slower, and each way to run
  a function object still works.

## Result

Median of the least time per run of 8 to 24 processes, in turns with main 5dd054dc51, on one box (2026-12-31):

| Program | Main | Here | Bytes |
| --- | --- | --- | --- |
| DeltaBlue | 0.179 ms | 0.165 ms | |
| Box2D | 5.84 | 5.55 | +2.3 % |
| EarleyBoyer | 9.57 | 8.92 | -1.2 % |
| Richards | 0.081 | 0.081 | -1.8 % |
| RayTrace | 0.570 | 0.571 | -0.5 % |
| NavierStokes | 3.07 | 3.08 | -1.1 % |
| Crypto (least) | 3.21 | 3.25 | +0.2 % |

Box2D grows because its functions are now only reached by long ways of named calls, which count their depth at more places
(#10080), nearly all of them in arms that do not run.

Still open: that counting costs DeltaBlue about 5 % (11,000 counts per run, half of them in front of `at`). Counting the longer way
in the callee's own slow arms would avoid it, but takes depth away from recursions that end.
