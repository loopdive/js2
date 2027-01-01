---
id: 10826
title: "Python: turn the imports that run against the package cut"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
# The interface between JavaScript's arrays and Python (src/ir/arrays/number-arrays.ts) is new; the rest of it is offset.
layer-budget-allow-middle:
  count: 1
  reason: "2027-01-01: the neutral interface for arrays of numbers needs 9 lines, 8 are taken out of the two files beside it"
related: [9491, 9872, 9905, 10820]
---

# Python: turn the imports that run against the package cut

## Problem

Python, C, the IR and each front end become packages of their own (project-lead decision of 2027-01-01, plan in the comments of PR 8775). No front end may import another one. `src/frontend/python` has 6 such value imports: 5 of `staged/kernels.ts` onto the C front end, 1 of `imported/shared-lists.ts` onto `src/ir/classes/number-arrays.ts`, which reaches the syntax tree of JavaScript. The files `src/compiler/python-*.ts` stay in the driver, which may import every front end.

## Implementation Plan

- **Kernels.** The class that compiles C texts to functions for Python moves to the driver (`src/compiler/python-kernels.ts`). Python keeps what it needs of it as a type (`staged/kernel-code.ts`) and gets the compiler as an argument, as `imported/join.ts` does already.
- **Arrays of numbers.** The program gives Python an object with the two operations (`src/ir/arrays/number-arrays.ts`) in place of the shape of the arrays. Only the JavaScript side knows that shape. The parameter for the type of the result goes, which was always the same.
- No other code changes.

Acceptance: no value import from `src/frontend/python` onto another front end or `src/ir/classes`; programs compile to the same bytes.

## Result

- 0 of the 6 imports are left, also through other files. Type-only imports onto `program-source.ts` and, in `code.ts`, onto `abi-bindings.ts` still reach files that belong to the JavaScript front end; they are among the 140 type-only imports that PR 8775 counts, and go once those declarations have moved.
- The fixture programs compile to the same bytes as on main (fa140b988e and later), on both backends; `tests/issue-9905-pytorch-kernels.test.ts`, `tests/issue-9872-shared-python-lists.test.ts` and `tests/issue-9518-python-import-page.test.ts` cover programs with kernels and with arrays of JavaScript.
