---
id: 10922
title: "Python: operator"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9721, 10746]
---

# Python: operator

## Problem

`sorted(rows, key=itemgetter(1))` and `reduce(operator.mul, numbers)` are common in Python programs. The typed frontend refuses the module.

## Implementation Plan

- **`operator-code.ts`** (new): the functions as Python code, made from a table with one row per operator. Each combination of argument types gets its own function, as for every module of the library.
- **`getters.ts`** (new): `itemgetter`, `attrgetter` and `methodcaller` make a function like that of a `lambda`. Constants stand in its code, because a place in a tuple has to be one; all other arguments are evaluated once, when the function is made, and it holds the values.
- **Reuse**: `holding` in `partials.ts` is the one place that makes a function with values in it, for `lambda`, `partial` and the three above. Before, `lambda` and `partial` had it twice.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. No new kind of instruction, no second way to hold values.

## Result

- `tests/fixtures/python/operators.py`, which `tests/issue-9491-python-frontend.test.ts` runs, has the same output as CPython, and so has every operator with every pair of whole numbers, floats, booleans and texts; the refusals are in `tests/issue-10922-python-operator.test.ts`.
- Not here: a table of functions such as `{"+": operator.add}`, which needs functions as values of one type.
