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

1. A program that declares no type anywhere says nothing about how large its integers get, so its top level is like a function without
   types: `PythonModule.isPlain`, asked by `PythonBody.hasLongIntegers`.
2. `hasAnnotation` in `names.ts` finds a declared type by the text alone, next to the other questions of that kind.

Structure and reuse: no new mechanism; variables of a module could hold integers of any length already.

Acceptance: the same output as CPython; programs that declare a type keep their bytes; no code twice.

## Result

Node 24, 2026-12-27: a loop of 2,000,000 rounds at the top level takes 5.1 ms, 3.2 ms before, CPython 3.14 126 ms. The program has 64,634
bytes instead of 21,664, since it can meet integers beyond 2^53 now.

Of the 908 programs of earlier reviews none is worse and 2 more run. The 21 typed fixtures have the same bytes. 250 generated
programs with arithmetic at the top level print what CPython prints. Test: `tests/issue-9882-python-objects.test.ts`, fixture `integers-at-the-top-level`.

Not in this change: a program that declares one type somewhere keeps the bound at its top level, and ends with `OverflowError` beyond it.
