---
id: 10994
title: "Python AOT: support sequence repetition and index dispatch"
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
related: [10991, 10934]
---

## Problem

The official CPython test_index stops on bytearray.__mul__. Operators,
explicit slot wrappers and augmented assignments must agree on index
conversion while respecting reflected arithmetic and mutable aliases.

## Acceptance

- Exercise all five built-in sequence types and index errors against the
  original CPython guest.
- Compare every test_index result with the pinned CPython 3.14.6 reference
  on linear Wasm, WasmGC and native ARM64 at -O3.

## Verification

The unmodified test.test_index produced the same 55 successful test IDs
as the CPython 3.14.6 WASI guest on linear Wasm, WasmGC and native
ARM64 with Clang -O3. All three runs had zero skips and failures.
The focused fixtures also compare exceptions, aliases, side effects
and reflected method precedence with the guest.
