---
id: 10908
title: "Python AOT: unwind large stacks without retaining dictionary snapshots"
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
related: [10623, 10902]
---

## Problem

The CPython contextlib stress tests register and unwind 10,000 callbacks.
Each ordered deletion keeps the entire table for speculative execution,
so draining a dictionary-backed deque retains quadratic storage. Generator
cleanup can also replace a deliberately cleared exception context.

## Plan

- Record the deleted entry's position and previous value. Check nested
  rollback after removals, reinsertion and reordering.
- Respect the exception state set by exit callbacks across suspension.
- Compare unmodified CPython tests on both backends with the WASI guest.

## Result

An ordered delete logs the old value and key position. A real permutation
saves only keys. A 2,500-key reverse drain and rollback restored every
entry in order and reduced median retained JS heap from 225,261,280 to
53,504 bytes across three trials. Position lookup still scans the keys.

Suspending handlers now expose their traceback before running the handler
and leave explicitly cleared exception contexts alone. Wrappers use
CPython 3.14.6's original update_wrapper and wraps functions, class
docstrings mask base docs and function modules are fixed at creation.

The standalone branch passed 263 tests across 16 files. Combined locally
with the full contextlib source and pending Python changes, both direct
backends matched all 58 guest tests in test_contextlib_async, including
10,000 callbacks. The synchronous module remains incomplete on dynamic
temporary file names and unknown dunder method declarations.
