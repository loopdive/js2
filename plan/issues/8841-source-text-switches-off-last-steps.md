---
id: 8841
title: "A JavaScript file with a function loses the last back-end steps: the bag of its source text becomes the BigInt wrapper"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
assignee: ttraenkler/claude-linear-landing
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: functions
goal: performance
sprint: current
related: [7983, 7984, 8012, 8327, 8483, 8773, 8842]
---

# #8841 — the text of a function switched off the optimizer

## Problem

Since #8327 (PR 8394) a function of a JavaScript file keeps its source text in a bag of its own,
`$SourceFunctionBag`. With it 19 rows in nine test files fail on main bbe6471391, among them `issue-7983-compact-records`,
`issue-7981-prepared-receiver-layout` and `prepared-invocation-context`. None of them shows a wrong
answer: they miss what the last steps make of the program.

## Cause

1. The slot of the bag was `anyref`, only to be another type than the `externref` slot of the ASCII method bag.
   `internalGcCarriers` turns every `externref` into `anyref`. Then the bag has the structure of the wrapper of a BigInt
   (`[[BigIntData]]`), a cast could no longer tell them apart, and the step rightly leaves the module alone. All steps after it
   (compact records, receiver layouts, fused reads, number regions) go with it.
2. Such a function is initialized by `js.object.init-source-function`. Compact records and the cursor methods knew only
   `js.object.init-function`.

## What changed

- The slot is a mutable `externref`, which no other carrier with one slot has, before the step and after it. The conversions
  that the `anyref` needed are gone, and with them an option of the initializer.
- Both passes get the list of all initializers (`initFunctions`).

## Result

- 18 of the 19 rows pass again. The other is the row of #8483, which failed before #8327 too and is marked as such.
- Acorn: 23 of 23 files, 2 of 2 API cases, and the module has 3,419,238 bytes; on main 6e143a4f4e it has 3,541,709 (3.6% more).
- Run time was not measured.
- `tests/issue-8841.test.ts` fails when the slot has the layout of a derived constructor's bag.
- The review found that the bags of an ASCII method and of a derived constructor share one structure. That is older: #8842.
- `issue-7983` counts tail calls now: #8731 made one of the calls it looks for a `return_call`.
