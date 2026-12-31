---
id: 9715
title: "Python: the module math"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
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
- **The last digit.** `print` shows all digits of a float. JavaScript's `Math`, whose code the IR has as intrinsics, is one digit off more often than glibc. `precise-code.ts` takes JavaScript's
  value and calculates what is missing with two floats for each number. This replaces no intrinsic: JavaScript programs keep theirs.
- **The most used functions stay fast.** `sin`, `cos`, `tan`, `acos`, `atan`, `atan2`, `exp`, `log`, `log2`, `pow` and `**` were on main with JavaScript's code when this landed. The precise way takes
  three to nine times as long, so they keep it.
- **`math.pi`** and the other four numbers are a table in `library.ts`, read where a program names them.
- **`*values`** of a function in the library arrives as one tuple.

What it removes: the table `MATH` and the second way to call a module's function in `lower-expression.ts`.

Acceptance: 2,000 random values for each function print what CPython 3.13 prints on both backends, but for 0.5 percent with another last digit (JavaScript's functions: as before), and the borders (0, infinity, NaN, the smallest and largest floats) are the same.

## Result

- 69 comparisons of 2,000 random values each, both backends equal to each other. No difference: `sqrt`, `ulp`, `acosh`, `erf`, `lgamma`, `hypot`, `fmod`, `remainder`, `dist`, `fsum`, `sumprod`, `prod`. The other new functions differ in up to 0.4 percent, by one digit, but for `cbrt`: glibc 2.39 is off by one there for every second number, ours is the float next to the true value.
- JavaScript's functions differ by one digit in 3 to 4 percent (`sin`, `cos`, `tan`, `atan`), 7 (`acos`, `log`), 10 (`exp`) and 18 percent (`atan2`) of the values.
- 35 functions for 50 border values each, and 9 functions of two numbers for 361 pairs: the same.
- Time for one call in a loop of 3 million, 2026-12-31, main c3ff185da4 against this: `sin` 11.9 and 12.0 ns, `exp` 10.2 and 10.1, `log` 10.2 and 10.2, `atan2` 12.4 and 12.2, `floor` 3.9 and 3.9, `sqrt` 5.2 and 1.9, `x ** 1.5` 20.2 and 17.4.

## Simplified

- One way to call a function of a module, whether its code is CPython's or ours; `_math_domain_error` is gone from the prelude.
- Texts, truth values and floats that the compiler knows are made in `constants.ts`.

## Not in this issue

- `fma`.
