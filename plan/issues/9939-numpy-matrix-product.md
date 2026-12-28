---
id: 9939
title: "Faster matrix products of NumPy arrays"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: frontend
language_feature: python
goal: ir-full-coverage
sprint: current
depends_on: [9933]
related: [9898, 9905]
---

# #9939 — Faster matrix products of NumPy arrays

## Problem

NumPy leaves products of matrices to a BLAS. Here each row of the product went through all rows of the second matrix,
which for large ones do not fit the processor's cache. XNNPACK's kernels, which PyTorch programs get with
[#9905](9905-pytorch-cpu-kernels.md), are for 32-bit numbers only.

## Implementation Plan

In `src/frontend/python/staged/numpy/kernels.ts`, as BLAS libraries do: four rows and four columns of the product stay in
registers, and parts of the second matrix that fit the cache are copied together first. The former loop stays for the
rows and columns that are left over, and so for vectors and narrow matrices. Every sum is added up in the same order as
before, so no digit changes.

## Acceptance criteria

- The same results as before for every shape, and no shape is slower.

## Result

Both hold (`tests/issue-9939-numpy-matrix-product.test.ts`). Milliseconds, 2026-12-27, Node 25, 4 cores (Xeon, 2.3 GHz):

| `float64` | Before | Now | NumPy, 1 core | NumPy, 4 cores |
| --- | --- | --- | --- | --- |
| 100 x 100 | 0.32 | 0.26 | 0.05 | |
| 200 x 200 | 2.5 | 2.0 | 0.42 | 0.14 |
| 200 x 200, the first in a program | 5.4 | 2.6 | | 1.3 |
| 400 x 400 | 20.1 | 15.6 | 2.9 | 1.1 |
| 800 x 800 | 175 | 123 | 20.4 | 7.7 |

Matrix times vector takes as long as before. A program with such a product is 1.2 KB larger. The rest is the processor:
OpenBLAS uses vectors of up to eight numbers and multiplies and adds in one step, WebAssembly has vectors of two.

The figure of 21 ms for 200 x 200 in [#9898](9898-python-numpy.md) was of an earlier version of the loop.
