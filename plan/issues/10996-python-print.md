---
id: 10996
title: "Python AOT: match print calls and legacy expression diagnostics"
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
related: [10994, 10991]
---

## Problem

The original test_print stops when dynamic source containing a Python 2
print statement escapes the compiler instead of raising SyntaxError.
The print builtin also handles keyword validation differently depending
on whether the current output is a Python object.

## Acceptance

- Preserve valid uses of print and exec as names. Match CPython's
  missing-parentheses message and range for legacy expressions.
- Verify argument handling, conversion order and stream errors against
  the CPython 3.14.6 WASI guest.
- Compare test_print results on both Wasm backends and ARM64 at -O3.

## Verification

The 9 original test_print IDs match CPython 3.14.6 on linear Wasm,
WasmGC and ARM64 with Clang -O3, without skips or failures. The
additional guest fixtures check error ranges and callback ordering.
