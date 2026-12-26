---
id: 8323
title: "Prepared IR path: Date.prototype[@@toPrimitive], so a Date converts in a program that names Symbol"
status: done
created: 2026-12-21
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: date
goal: ir-full-coverage
sprint: Backlog
related: [8297, 7934, 8589, 8903]
---

# #8323 — Date.prototype[@@toPrimitive] on the Prepared path

## Problem

#8297 gives a Date its default-hint String conversion, told by the Date brand inside OrdinaryToPrimitive. A program
that admits Symbol first runs GetMethod(value, @@toPrimitive) (§7.1.1 step 2, `exoticToPrimitive`), and for a Date
that lookup reaches `%Date.prototype%`, which the realm lookup does not model. So once a program names Symbol, every
`+`, `==` or `String()` of a Date traps at run time
(`unreachable` at `native-realm builtins:unmodelled:%Date.prototype%`).

Observed by the fresh-context review of PR #8379 (2026-12-21, a Symbol-admitting probe with `new Date(7) + 1`; Node
prints `Thu Jan 01 1970 …1`). Not yet measured on test262: ES2015 files that name Symbol and convert a Date are the
likely population.

A second gap of the same root: an object that only inherits from Date.prototype (no Date brand) converts in the
numeric order, while the spec's Date.prototype[@@toPrimitive] would answer the default hint as String for it too.

## Implementation Plan

Measured 2026-12-25 on main 552b9ba5a, standalone: in a program that only holds `Symbol("s")`, `date - 34`, `+date`,
`date < date`, `date + 1` and `==` all end at the trap. #8903 gives the realm `Date.prototype[@@toPrimitive]` where the
source spells `Symbol.toPrimitive`. What is left are the programs that hold Symbols and do not spell it.

- The realm holds such a value where the source reads its key (`ProgramObjects.symbolKeys`). A `with` statement already
  counts as a read of @@unscopables, because the language reads it there. Likewise the conversion of an object reads
  @@toPrimitive: `programObjects` adds it where the realm holds `Symbol` and Dates.
- The Date hint of the ordinary conversion is left out exactly where that lookup runs, no longer where the source reads the
  key: `Symbol` may be a binding of the program's own (#8880), and then no lookup runs.
- Nothing else changes: the method, its rung and its row are #8903's.

Tried and dropped: leaving the lookup out where the program can define no method under the key. No survey of the source
finds every way to the symbol (`Symbol.valueOf().toPrimitive`), and the program then prints a wrong answer.

Acceptance criteria

- Such programs print what Node prints, also for an heir of Date.prototype and for a method defined under the key.
- Quality: no second Date conversion and no second survey.

## Result

`tests/issue-8323-date-beside-symbol.test.ts`, 15 programs with Node's results.
