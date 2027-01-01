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
- `commonStorage` (`src/ir/classes/sealed-results.ts`): one rule for all forms of numbers (`commonNumber`) where there was one for
  optional numbers alone. int32 and f64 give f64, with one kind of hole beside them the f64 that has it, with two kinds the general
  form.
- `chainedResults`: a chain of int32s gives f64, which hands the result on unchanged. The pass that narrows results makes int32s of
  them again where all are.
- Code quality: the storage of a number has a name (`NUMBER` beside `OPTIONAL_NUMBER`), what the hole of a number stands for is
  asked in one place (`absentIn`), and there is no new form of a value.
- Code taken out with it: "this, or else that" is written once (`either`) where four places spelled the branches, and the three
  equality tests share their type. The middle layer gets 5 code lines smaller.
- Done when cd gains, and every pair of numbers, NaN, -0, undefined and null compares as in the JS engine on both backends.

## Result

cd of "Are We Fast Yet", built as the CLI does, in Node 25, 2027-01-01, on top of #10771, #10808, #10941, #10943 and #10944 (main
does not prove its classes yet): best of four runs in turn 142 ms before and 80 after, V8 86. Without the optimizer 131 and 93.

## Review

A review with fresh context ran some 150 programs in Node and here (all pairs of such values, chains of every mix of results, calls
from general code, recursions three million deep, 105 random programs) and found no wrong answer. What it found in the tests is
fixed: a chain of int32s that is handed on by `??` is now called 200,000 deep (`tests/issue-9582-typed-results-in-chains.test.ts`; it
overflows the stack where the result stays an int32), the functions of `tests/issue-10975-numbers-or-nothing.test.ts` call themselves
so that they are still there when their types are read, and the list of slow helpers has only names that exist. `commonNumber` and
`sameNumber` became shorter. `sameNumber` keeps its name beside `sameReference`, its sibling in the same file.
