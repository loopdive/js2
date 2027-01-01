---
id: 10977
title: "Python AOT: compile CPython itertools.groupby and its shared group iterator"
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
related: [10623, 10974]
---

## Problem

The original statistics module depends on itertools.groupby. Its groups
borrow the same iterator and a single buffered item. A key callback or an
equality test can advance either iterator recursively.

## Implementation Plan

- Compile the three traversal functions from CPython 3.14.6
  Modules/itertoolsmodule.c with Clang and WASI SDK 29.
- Keep Python object identity, callbacks and rollback in the evaluator.
  Share the existing comparison and iteration protocols.
- Compare original test_itertools cases with the CPython WASI guest and
  check the next failure in the strict test_statistics run.

## Resolution

Use the original groupby_step, groupby_next and _grouper_next with an
invocation-local handle table. Retain the C state through reentrant calls
and checkpoint all changes through the evaluator heap. Reuse an idle Wasm
instance without retaining callbacks. Remove the eager product definition
that hid the existing lazy implementation.

Seven selected test_itertools methods match the original guest's test IDs
and outcomes on the combined Python tree on linear Wasm, WasmGC and ARM64
-O3. The standalone unittest run still requires set.difference from the set
operations branch. The full test_itertools module requires inspect.ismodule
in doctest. The original statistics module now imports groupby and reaches
math.hypot in the integrated run.
