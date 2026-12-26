---
id: 9715
title: "Python: the module math"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9621, 9642]
---

# Python: the module math

## Problem

Of `math` only `sqrt` and `floor` work. CPython's module is written in C, so its source cannot be compiled as `bisect` and `heapq` are.

## Implementation Plan

- **`math-code.ts`**: the module in Python without types, as `json-code.ts`. The special cases, messages and algorithms are those of `Modules/mathmodule.c` in CPython 3.13.
- **The last digit.** `print` shows all digits of a float. JavaScript's `Math`, whose code the IR has as intrinsics, is one digit off in 2 to 10 percent of the values of
  `exp`, `sin`, `pow` and others, glibc in less than 0.4 percent. So `precise-code.ts` takes JavaScript's value and calculates what is missing with two floats for each number. This replaces no intrinsic: JavaScript programs keep theirs.
- **`math.pi`** and the other four numbers are a table in `library.ts`, read where a program names them.
- **`*values`** of a function in the library arrives as one tuple.

What it removes: the table `MATH` and the second way to call a module's function in `lower-expression.ts`.

Acceptance: 2,000 random values for each function print what CPython 3.13 prints on both backends, but for 0.5 percent with another last digit, and the borders (0, infinity, NaN, the smallest and largest floats) are the same.

## Result

- 69 comparisons of 2,000 random values each, both backends equal to each other. No difference: `sqrt`, `ulp`, `acosh`, `erf`, `lgamma`, `hypot`, `fmod`, `remainder`, `dist`, `fsum`, `sumprod`, `prod`, `log(x, base)`. All others up to 0.4 percent, by one digit, but for `cbrt`: glibc 2.39 is off by one there for every second number, ours is the float next to the true value.
- 35 functions for 50 border values each, and 9 functions of two numbers for 361 pairs: the same but for `pow(1.7976931348623157e308, 0.5)`, whose true value is nearly in the middle between two floats.
- Beyond a million `sin`, `cos` and `tan` are JavaScript's, 3 percent of them with another last digit.
- Time for a million calls, in ms, against CPython 3.13 on the same machine: `sin` 36 against 41, `cos` 36 against 41, `sqrt` 2 against 34, `floor` 3 against 42, `cbrt` 25 against 47, `log` 61 against 39, `atan` 92 against 39, `pow` 125 against 48, `gamma` 195 against 97.

## Simplified

- One way to call a function of a module, whether its code is CPython's or ours; `_math_domain_error` is gone from the prelude.
- Texts, truth values and floats that the compiler knows are made in `constants.ts`.

## Not in this issue

- `fma`, `float ** float`, `import math as m`.
