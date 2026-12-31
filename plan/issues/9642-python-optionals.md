---
id: 9642
title: "Python: values that can be None, nsmallest and nlargest"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9621, 9634]
---

# Python: values that can be None, nsmallest and nlargest

## Problem

Only an instance can be None. `int | None` is refused, although typed programs use it often, and `nsmallest` and `nlargest` of
`heapq` need it: `min(it, default=sentinel)` gives an element or an `object()` that stands for none.

## Implementation Plan

- **Representation (`optionals.ts`):** a tuple with one element, or null. No new struct kind and no new IR.
- **Where it is known not to be None:** facts stand among the names that are bound, so branches, loops, `break` and `try` treat them
  as they treat those. A fact holds only for variables that no other code changes, and an assignment ends it; a loop and
  a `try` forget those of the variables that they assign before they start.
- **`object()` that marks a missing value:** the same type, whose nothing has another name than None.
- **Functions without types:** a variable can have one place for each type, a local name for a function is a constant, and a `try` around
  `len(x)` is decided by the type of `x`.
- **Less in one place:** `inference.ts` decides the type of a result alone; before, three places compared types with None.

Acceptance: programs print what CPython prints on both backends or are refused with the line; `nsmallest` and `nlargest` run from CPython's file.

## Result

- 360 random programs with values that can be None (branches, loops, `try`, conditions, `or`) and 100 with `nsmallest` and `nlargest` over
  numbers, strings, tuples and generators, with and without `key`, print the same as CPython 3.12 on both backends or are refused.

## Not in this issue

- `merge` of `heapq`: it puts iterators, methods and values of several types into one list.
- `int | None` at the border to TypeScript.

## Review (2026-12-26)

The independent review (see 9634) found that what the compiler knew about a variable in a `try` outlived a `finally` that assigns it, which gave wrong
results. Fixed with a structure of its own for this knowledge (`known.ts`) in place of texts among the bound names, and `variables.ts` for the places.
Also new: a value becomes optional wherever it is stored (`adapted`, the one conversion now), knowledge from the condition of a comprehension, from both
arms of `a if c else b` and behind `while x is None`. Regression tests: `tests/fixtures/python/known-values.py`.
