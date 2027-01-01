---
id: 10848
title: "Python AOT: compile CPython ipaddress with full-width integer formatting"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10623, 10821, 10840]
# Generated verbatim from CPython 3.14.6 Lib/ipaddress.py, one entry per upstream line.
loc-budget-allow:
  - src/stdlib/generated/python-ipaddress.ts
---

## Problem

The original ipaddress library uses cached descriptors, iterable superset
checks and integer formats with prefixes and grouped, zero-padded digits.
Direct evaluation currently stops before the official IPv4 and IPv6 cases run.

## Implementation Plan

Use the original library and descriptor implementation. Share integer
rendering across ordinary and wide values and preserve short-circuiting
when checking a set against an iterator. Compare the full test_ipaddress
module with the pinned CPython 3.14.6 WASI guest on Linear and WasmGC.

## Result

The unmodified Lib/test/test_ipaddress.py ran all 211 cases with the same
passing IDs as the guest and no skips on both backends. The 29 other complete
modules checked here passed another 422 executions per backend. The selected
modules cover just part of the full CPython suite.

The frontend now shares range arithmetic, integer rendering and index
validation. Its dictionary lookup compares colliding custom keys inside
the target container, including the tuple keys used by lru_cache.
The original C buffer and tuple hash routines run in a lazy Wasm module.
The tests in tests/issue-10848-python-ipaddress.test.ts check the guest's
output for the library and the underlying protocols on both backends.
