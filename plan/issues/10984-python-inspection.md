---
id: 10984
title: "Python AOT: compile CPython inspect predicates and source lookup"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10982, 10977]
---

## Problem

The original doctest loader calls inspect.ismodule before it can discover
examples in library modules and documentation files. A type test alone
does not identify the defining module of a wrapped function or descriptor.

## Implementation Plan

- Compile the checked CPython 3.14.6 inspect sources with the Python evaluator.
- Preserve Python type identities, module metadata and descriptor semantics.
- Compare discovery and selected upstream tests against the embedded WASI
  guest and report complete modules separately.

## Verification

The 18 focused assertions cover the two Wasm backends. In a combined
tree with the pending Python PRs, 47 selected original tests matched
CPython 3.14.6 on linear Wasm, WasmGC and native ARM64 at -O3. These
include 34 module tests, 12 doctests and test_doctest2.test_testmod.
The two Wasm backends also matched the guest's discovery of 741 tests
in test_statistics, test_itertools, test_math, test_heapq and test_bisect.
Discovery alone does not establish a pass. Full test_module still needs
finalizer lifetime analysis for cycles.
