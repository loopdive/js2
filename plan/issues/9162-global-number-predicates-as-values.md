---
id: 9162
title: "isNaN and isFinite called through a value stop the program"
status: done
sprint: current
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: global-functions
goal: ir-full-coverage
related: [8213, 8221, 8635, 9038]
loc-budget-allow:
  # 2026-12-24: +4, the names of the two functions beside `NUMBER_PREDICATES`, whose rows are now made from them.
  - src/runtime/contracts/native-realm-catalog.ts
test: tests/issue-9162-global-number-predicates-as-values.test.ts
---

# #9162 — `isNaN` and `isFinite` called through a value

## Problem

Since #8213 the realm holds the global functions as values, but it could not
call these two. `[NaN, 1].map(isNaN)`, `const f = isFinite; f(x)` and
`isNaN.call(null, x)` compile and then trap: "call through a value of a
built-in the realm cannot call". Node's own library passes both around
(`primordials`), and in a library that is compiled once (#8635) every such call
goes through a value.

Measured on main `1684a0b177`: the four programs of the new test all trap.

## Implementation Plan

- `src/runtime/contracts/native-realm-catalog.ts`: `GLOBAL_NUMBER_PREDICATES`;
  the two rows are `native`.
- `src/ir/program/dynamic-number-predicates.ts`: the test of a number that
  `Number.isNaN` and its siblings run becomes one function (`holdsOf`);
  `globalNumberPredicate` runs it on the argument's ToNumber.
- `src/ir/program/dynamic-prototype-methods.ts`: one rung each, held with the
  family `globalFunction`, like the URI functions.
- `src/ir/objects/source-plain-objects.ts`: a global function read as a value
  holds that family.
- Quality: no second copy of the number test, no new module, no new selector
  (both functions already have one).
- Accepted when the new test agrees with Node and no program that reads neither
  as a value changes.

## Result

The four programs of `tests/issue-9162-global-number-predicates-as-values.test.ts`
answer as Node does.

Fresh-context review: no wrong answer; direct calls, `Number.isNaN`, `parseInt`
and `decodeURI` as values compile to the same bytes as before. Its three points
on form (one group of rungs, one test per node, a comment) are fixed.
