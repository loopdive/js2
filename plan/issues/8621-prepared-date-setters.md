---
id: 8621
title: "Prepared path: Date.prototype's component setters (setFullYear to setMilliseconds, local and UTC)"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir, runtime
language_feature: date
goal: ir-full-coverage
related: [1440, 8154, 8297, 8323]
---

# #8621 — Prepared path: Date's component setters

`test/built-ins/Date` has 209 files that do not pass on the Prepared path (full run of main `e5731fa4c2`,
2026-12-22). 126 of them are under `prototype/set*`: a call of one of the 14 setters is the run-time abort
"call through a value of a built-in the realm cannot call". Date's strings and conversions are #8297 (PR 8379); no
setter needs them.

## Implementation Plan

#8154 left the parts ready: every component of a time value by index, and MakeDate with TimeClip.

| module | change |
| --- | --- |
| `src/shared/contracts/date-components.ts` | one table: setter name, first component it sets, number of arguments. The realm catalog's `length` rows are derived from it and lose their hand-written copies |
| `src/ir/program/dynamic-date.ts` | one arm for the 14 setters and Annex B's `setYear`, whose own body goes. Coercing arguments that a call may not have passed becomes one helper, which `Date.UTC`, the constructor and `setTime` use too |
| `src/runtime/wasmgc/values/date-calendar-bodies.ts` | the calendar body takes a flag for the rule that the years 0 to 99 count from 1900. `Date.UTC`, the constructor and `setYear` have that rule; the other setters do not |

Acceptance: the setter files pass and no passing Date file is lost; agreement with node for every setter, every
argument count, years before 100 and invalid dates; no second arm or table for a setter.

## Result (2026-12-22, branch `claude/ir-date-setters`)

`scripts/ir-census/prepared-census.mts --harness real`, standalone; before: the full IR run of main `e5731fa4c2`.

| files | before | after |
| --- | ---: | ---: |
| setter files that did not pass (125 of `built-ins/Date`, 1 of `annexB`) | 0 / 126 | 125 / 126 |
| control: a sample of Date files that passed (40 setter files, 25 others) | 65 / 65 | 65 / 65 |

- Open: `annexB/built-ins/Date/prototype/setYear/this-time-nan.js` constructs `new Date({})`, which #8297 brings.
- `setFullYear` and `setYear` read the time value before they coerce the year, as the specification says and test262
  checks; V8 reads it after. One test pins the specification's answer.
- The bytes of a program that calls `Date.UTC`, a component constructor, `setTime` or `setYear` change: the calendar
  body has one more parameter. A program without a Date holds none of it.
