---
id: 10207
title: "Integers of any length at the top level of Python programs without annotations"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [10087, 10166, 10177, 10190]
import-cycles-allow:
  - frontend->ir: 59 # 2026-12-27 (#10207): the grant of #10190, restated; this change adds no edge
---

# Integers at the top level

## Problem

`total = 1`, `for i in range(1, 31): total *= i`, `print(total)` ended with `OverflowError`, while the same code in a function without
annotations was right (#10087). The code outside of functions kept the bound of `int`, since a program with types needs its bytes to stay.

## Implementation Plan

1. A program that declares no type anywhere says nothing about how large its integers get, so all its code is like a function without
   types, also `def main():`, which has nothing to declare: `PythonModule.isPlain`, asked by `PythonBody.hasLongIntegers`.
2. `hasAnnotation` in `names.ts` finds a declared type by the text alone, next to the other questions of that kind.
3. More such integers now meet Python's library. Where they go decides, before the call: a count or an index (`COUNTS` in `generic.ts`)
   is an `int`; integers and the lists beside them get one kind (`besideLists`); our own `json` and `textwrap` (`isRewritten` in
   `module.ts`) and an `Any` have the bound of `int`. An object that goes to these two becomes an `Any` (`anyOfObject`).

Structure and reuse: variables of a module could hold integers of any length already. The new conversion stands beside the others in
`objects/conversions.ts` and shortens with the existing `shortInteger`.

Acceptance: the same output as CPython; programs that declare a type keep their bytes; no code twice.

## Result

Node 24, 2026-12-27: a loop of 2,000,000 rounds at the top level takes 5.1 ms, 3.2 ms before, CPython 3.14 126 ms. The program has 64,634
bytes instead of 21,664, since it can meet integers beyond 2^53 now.

Of the 908 programs of earlier reviews none is worse and 2 more run. Of the 21 fixtures without objects 20 have the same bytes; the other one, `formats.py`, declares no type. 250 generated
programs with arithmetic at the top level print what CPython prints. Tests: `tests/issue-9882-python-objects.test.ts`, fixtures `integers-at-the-top-level` and `values-for-the-library`.

An independent review compared 305 programs with CPython. It found functions without parameters that kept the bound, and four regressions in calls of
the library: `json.dumps` of mixed dictionaries, an `Any` beside a computed integer, the width of `textwrap`, and `heapq.nsmallest`, `nlargest` and
`heappushpop`. All are fixed (step 3). 1,136 more programs, made for these cases, show no other difference that is new.

Merging main showed one more gap: the type that the parser gives to `self` counted as a declaration, so a program with a class kept the
bound. An integer that shares a list or a variable with an instance has the bound of `int`, since an instance cannot be an object yet.

Not in this change: `json.dumps` of an untyped dictionary whose keys are no texts raises `NotImplementedError`. A program that declares one type somewhere keeps the bound at its top level, and ends with `OverflowError` beyond it.
