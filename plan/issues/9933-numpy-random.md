---
id: 9933
title: "Random numbers of NumPy: numpy.random"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: low
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
sprint: current
depends_on: [9898, 9913]
related: [9898]
loc-budget-allow:
  # 2026-12-27: text of NumPy, written by scripts/numpy/build-library.mts
  - src/frontend/python/staged/numpy/generated/sources.ts
---

# #9933 — Random numbers of NumPy: numpy.random

## Problem

`np.random` was refused ([#9898](9898-python-numpy.md)). Most programs with NumPy start with random numbers, and expect
the same ones for the same seed.

## Implementation Plan

- NumPy's distributions for `Generator` and for `RandomState`, and the Mersenne Twister, are its own C, taken by
  `scripts/numpy/vendor.py` (`third_party/numpy/random.c`). js2's C frontend has no `goto`: `extract_c.py` turns the parts
  between labels into the cases of a repeated `switch`.
- `numpy/random/kernels.ts` has what the frontend cannot take from NumPy: PCG64, whose C returns structs of 128-bit
  numbers, and `SeedSequence`, which is Cython. NumPy calls its generators through pointers; here one function chooses.
  One template makes the loops of all distributions.
- The rest of `numpy/random/` is the Python on top, after NumPy's Cython: parameters and their checks, `integers`, `choice`,
  `shuffle`, `permutation`, seeds. It is a library of its own, so that other programs do not read its C.
- Without a seed the program asks the host for random bits (`randomness@1`), else it imports nothing.

Quality: `Generator` and `RandomState` share one class for all they have in common; a distribution is one row of a table
and one short method.

## Acceptance criteria

- Every function draws the numbers of NumPy 2.5.3 for a seed, with the same errors for wrong parameters.
- What is missing is refused with its line.

## Result

Both hold (`tests/issue-9933-numpy-random.test.ts`). Of 134 compared programs, 119 print the same.
Six differ in the last digit of a number: distributions use `exp`, `log` and the like, which js2 and the C library of
CPython now and then round differently. Nine are refused or end with an error that says what is not supported.

A program that prints `default_rng(42).random(3)` has 83.4 KB, 1 KB more than one that prints another array. A million
numbers, 2026-12-27, Node 25, 4 cores, js2 and NumPy in CPython 3.13, one run in milliseconds: `random` 8.8 and 4.1,
`standard_normal` 18.2 and 12.2, `integers` 8.1 and 4.6, `poisson` 63 and 39, `np.random.randn` 32 and 13, `permutation` 39
and 14.

Not there yet: `multivariate_normal`, `bytes`, reading and setting the state, `PCG64DXSM`, `Philox`, `SFC64`, other types
than `bool`, `int64` and `float64`, choices from texts.
