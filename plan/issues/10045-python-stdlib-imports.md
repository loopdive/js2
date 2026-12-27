---
id: 10045
title: "Python AOT: import several modules and compile CPython's colorsys"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9491, 9550, 9621, 9982]
---

## Problem

The parser refuses `import codecs, sys` before resolving either name.
CPython 3.13.18 uses that syntax throughout its library. Its colorsys
module also reads floating-point constants defined outside its functions.

## Implementation Plan

- Parse each clause as an ordinary import in order, preserving aliases and
  positions. Check dotted names, class suites and a failing second import.
- Ship Lib/colorsys.py unchanged in third_party/cpython. Resolve its
  constants during specialization and expose the same file to evaluation.
- Compare all six public conversions against the pinned source on WasmGC,
  linear memory and evaluation. Measure parser acceptance separately.

## Result

On 2026-12-27 the ten cases in tests/issue-10045-python-stdlib-imports.test.ts
passed. The Python fixture uses the unmodified colorsys.py from CPython
3.13.18. Running it with that file on PYTHONPATH produced the expected
text. The AOT backends and evaluation printed exactly that text. A separate
grid over five values per input, six functions and three output channels
agreed with CPython on all 2,250 results per typed backend. The typed
compiler infers a possible None after the last branch of hsv_to_rgb, so
the grid checked for None before indexing that result.

Run `node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Python-3.13.18/Lib`.
Against f723a4f38100e8 the count rose from 387 to 426 of 633 files, with no
previously accepted file lost. The first refusal in 101 files was a bytes
literal. This measures parsing only. The separate loop-else change is
not included. Existing restrictions on typed import aliases and nested
imports still apply. The evaluator handles both.

## Using original C alongside original Python

Local comparison using CPython 3.13.18 on 2026-12-27. The inputs were
the unmodified math_isclose_impl and _statistics__normal_dist_inv_cdf_impl
function bodies, each with a small scalar wrapper, an opaque module pointer
and an error flag in place of PyErr_SetString. These were isolated kernel
tests, not imports of the full extension modules.

- The project C compiler and Clang targeting wasm32 ran the same four
  isclose cases, covering equality, inequality, infinity and a negative
  tolerance.
- The project compiler refused the forward goto to the error label in
  the inverse CDF. Clang ran the median, 97.5th percentile and invalid
  input with a log import. The Wasm caller observed the error flag.
- Prefer original Lib files. Keep scalar C in the shared IR where possible.
  The first C improvement to test is forward jumps to cleanup labels.
  A Clang object needs a linking path with the same memory, allocator and
  imports. Modules using Python objects also need the object lifetime,
  exception and initialization contracts of the CPython C API.
