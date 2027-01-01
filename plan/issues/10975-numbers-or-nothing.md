---
id: 10975
title: "Comparing and returning values that are a number or undefined needs no box"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9045, 9151, 9582, 9609]
---

# #10975 — Numbers or nothing

## Problem

A field or an element that holds a number or undefined is an f64 in which one NaN stands for undefined (or null). Two places boxed
such values although both sides were known:

- `a === b` where both can be undefined. A box for each and a call of `__js_strict_eq`.
- Strict code returns the result of a call as it is (§15.10), so the functions of such a chain need one form for their results. An
  int32 beside an f64, or beside a number that can be undefined, made that form the general one, and so did int32s alone.

cd of "Are We Fast Yet" spends its time in `compareTo`, which returns `this.compareNumbers(this.y, other.y)`, and that begins with
`if (a === b)`. Both applied, in a tree that looks up every position.

## Implementation Plan

- `sameNumber` (`src/ir/classes/sealed-values.ts`): `f64.eq`, and where both sides can be a hole, also whether both are one. Two
  kinds of holes are equal by `==` only. It stays the one place that compares known numbers.
- `commonStorage` (`src/ir/classes/sealed-results.ts`): one rule for all forms of numbers (`commonNumber`) instead of one for each.
  int32 and f64 give f64, with one kind of hole beside them the f64 that has it, with two kinds the general form.
- `chainedResults`: a chain of int32s gives f64, which hands the result on unchanged. The pass that narrows results makes int32s of
  them again where all are.
- Code quality: the storage of a number has a name (`NUMBER` beside `OPTIONAL_NUMBER`), no new form of a value and no new helper.
- Done when cd gains, and every pair of numbers, NaN, -0, undefined and null compares as in the JS engine on both backends.
