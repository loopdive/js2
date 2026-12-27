---
id: 9898
title: "NumPy in Python programs, from its own Python and C source"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9550, 9879, 9885, 9887]
loc-budget-allow:
  # 2026-12-27: generated, the text of third_party/numpy as constants; nobody edits it.
  - src/frontend/python/staged/numpy/generated/sources.ts
---

# `import numpy as np` in evaluated programs

## Problem

Python programs with numbers use NumPy. NumPy's core is 2.2 MB of Wasm when clang compiles all of it, and it needs 313
functions of CPython's C API (measured 2026-12-26 with NumPy 2.5.3). A program needs few of its loops.

## Implementation Plan

- `scripts/numpy/vendor.py` takes parts of NumPy out of its source distribution: its loops in C for `bool`, `int64` and
  `float64` with templates expanded, `dragon4.c`, and 100 functions in Python, all unchanged (`third_party/numpy`).
- `staged/numpy/` is the layer underneath, which NumPy writes in C on objects of Python: arrays, types, the calls of
  loops (`ufunc`), and the text of arrays. In Python where it only decides, so that it runs at compile time; in C where
  it touches elements.
- js2's own C frontend translates the kernels that a program calls, not clang: only these reach the module.
- The evaluation learns what the files of NumPy use: relative imports, `issubclass`, `divmod`, `__format__`,
  `__index__`, `dict.fromkeys`, any step of a slice, attributes that Python's own types surely do not have, and
  formats of numbers that only the run knows (`standard/formats.ts`).
- A variable that only the passes of a loop set can be used behind it: the program is evaluated again with the first
  pass ahead of that loop (`NeedsFirstPass`).
- What is not supported is refused with its line, or ends the program with `NotImplementedError` if only the run shows it.

Quality: one module for each concern of arrays; one table for all functions of `umath`; `isNumber` no longer takes a
library's class with the name `bool` for a number of Python.

## Acceptance criteria

- Programs for every exported function, errors, texts, loops, and random programs print what NumPy 2.5.3 prints.
- The three older fixture programs keep their bytes.

## Result

Both hold (`tests/issue-9898-numpy.test.ts`). Besides the 24 programs of the test, 280 random programs had the same output.

Costs, 2026-12-27, 4 cores, Node 25: a program that prints `np.arange(3) + 1` has 83 KB (21 KB compressed) and compiles
in 1.1 s, 0.1 s of it in the evaluation. 300 passes of `y = x * 2.0 + 1.0; z = np.sqrt(y * y + 1); z.sum()` over 100,000
numbers take 330 ms, NumPy in CPython 120 ms, and 120 ms more for its import. js2's C frontend against clang `-O3` for the
same loops: addition 0.088 and 0.123 ms, square root 0.186 and 0.187 ms, sum 0.059 and 0.045 ms, a product of 200 x 200
matrices 21.0 and 12.2 ms. NumPy with OpenBLAS takes 0.2 ms for that product.

Not there yet: `random`, `linalg`, `unique`, `median` and `percentile`, `einsum`, `where=`, other types.
