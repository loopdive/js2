---
id: 10982
title: "Python AOT: compile CPython math reductions and vector norms"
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
related: [10623, 10969, 10977]
---

## Problem

The original statistics module stops at math.hypot after groupby is available.
Simple summation loses partials and eagerly converting generators changes
the order of conversion errors and side effects.

## Implementation Plan

- Compile the norm, fsum, sumprod and gamma algorithms from the pinned
  CPython 3.14.6 Modules/mathmodule.c using Clang and WASI SDK 29.
- Retain Python iteration, conversion and arithmetic protocols, including
  mixed types, reentrancy and exact arbitrary precision integer operations.
- Compare edge cases and original CPython tests with the embedded reference
  guest. Measure both Wasm backends and native ARM64 -O3 on the combined tree.

## Result

The evaluator runs the original reductions, gamma functions, frexp,
nextafter, ulp and inverse normal CDF through a lazily compiled Wasm module.
The arithmetic callbacks keep Python objects on the evaluator heap.
Each nested call borrows an independent frame. An exception discards the frame.

The combined Python changes pass 17 original math tests and six statistics
tests on linear Wasm, WasmGC and ARM64 -O3 with matching reference IDs.
The full suites still reach an unsupported inspect.ismodule in doctest.
Other cases need float.fromhex, runtime iteration and longer loops.
