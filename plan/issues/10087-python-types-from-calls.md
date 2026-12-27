---
id: 10087
title: "Python functions without annotations get their types from their calls, and fast integers of any length"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9882, 9491, 9886]
import-cycles-allow:
  - frontend->ir: 59 # 2026-12-27 (#10087): the grant of #9882, restated; this change adds no edge
---

# Python functions without annotations get their types from their calls

## Problem

Since #9882 a parameter without a type is an object of CPython, and so is everything calculated from it. The project
lead decided on 2026-12-27 that the compiler finds the real types first and falls back to objects only for values where
it cannot prove them, and that the lessons from JavaScript come to Python. Measured on the head of #9882, Node 24, best
of 5: `fib(30)` 8 ms with types, 92 ms without, CPython 77 ms; a sum over a list of floats 1.5, 99 and 50 ms.

## Implementation Plan

1. **One version of a function for each combination of argument types.** `generic.ts` does that for the functions of
   Python's library. `versions.ts` holds what a function of the program needs in addition: at most 8 versions, the result
   type through a dry run, recursion while that run is not finished. Exact, so no check and no guess is needed.
   Without a version that works, the function takes objects as before.
2. **`INTEGER`, an integer without a bound.** `fib(n)` can only be fast if `a + b` is an operation on numbers. A value is
   a number up to ±(2^53 − 1), else a NaN with the address of CPython's integer. One comparison after `+`, `-` and `*`
   finds both a long result and a long operand. `objects/integers.ts` has these operations, `ownership.ts` counts the
   references of a NaN only, and `objects.c` has the slow ways.
3. Divisions by zero and unpacking print the texts of Python 3.14 in programs with types as well, through one function
   of the prelude in place of three.

Structure: no second translator. Calls of functions and methods share `callOwn`; variables, results and refused versions
are in `Knowledge`, as the other facts that start the translation again.

Acceptance: programs without annotations print what CPython prints, also beyond 2^53; programs with types change only in
the texts above; no leak; faster than CPython on both programs above.

## Result

Node 24, WasmGC, best of 5, 2026-12-27, all programs without annotations:

| Program | before | now | CPython 3.14 |
| --- | --- | --- | --- |
| `fib(30)` | 89 ms | 15 ms | 77 ms |
| sum over a list of floats | 99 ms | 1.5 ms | 33 ms |
| longest Collatz chain below 30,000 | 261 ms | 45 ms | 153 ms |
| product of two 120 × 120 matrices | 211 ms | 13 ms | 74 ms |
| primes below 1,000,000 | 111 ms | 34 ms | 61 ms |
| Caesar cipher over a text | 99 ms | 7 ms | 12 ms |
| nine queens | 7.4 ms | 4.1 ms | 1.7 ms |
| quicksort of 50,000 numbers | 193 ms | 202 ms | 87 ms |
| words counted in a dictionary | 17 ms | 27 ms | 6 ms |

908 programs compared with CPython: 694 print the same (672 before), and none of those that did before stopped doing so.
An independent review with 3,500 more programs, most of them generated, found six groups of faults, among them wrong
comparisons in tuples, `isinstance`, a freed integer in a field and compiles that never ended. All are fixed and in the
fixture `integers-everywhere.py`. Of its generated programs, all 1,800 with
integers print the same now, and 1,460 of 1,500 with mixed types; the other 40 already differed before. Programs
with types are up to 1.7 KB smaller.

Tests: `tests/issue-9882-python-objects.test.ts` with the fixtures `versions.py`,
`integers.py` and `integers-everywhere.py`.

## Left for later

- A list or dictionary that starts empty has no type until later, so quicksort and the word count still use objects.
- Fields without a type, functions as arguments, `**` with a variable exponent, integer literals beyond 2^53.
- A program with `INTEGER` takes 690 KB, since the slow ways bring CPython's types along.
