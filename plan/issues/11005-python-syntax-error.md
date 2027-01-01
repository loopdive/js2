---
id: 11005
title: "Python AOT: preserve SyntaxError location details and metadata"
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
related: [11001, 11003]
---

## Problem

The original traceback formatter cannot read SyntaxError._metadata while
running test_setcomps and test_unpack_ex. SyntaxError ignores seventh
fields, accepts invalid sizes and keeps stale positions on reinitialization.

## Implementation Plan

- Compare CPython 3.14.6 Objects/exceptions.c and the WASI guest for iterable
  locations, invalid argument counts, missing fields and reinitialization.
- Implement the constructor and location rendering in standard/exceptions.ts.
  Reuse the same path for IndentationError and TabError.
- Run differential programs on both Wasm backends and ARM64 -O3, retry the
  original doctest modules with the open Python PRs and trace the next error.

## Implementation notes

The original test_setcomps then reached iteration of a set of lambdas.
Reuse iterableOrder in comprehensions.ts to track the same insertion history
as set(iterable). Preserve TypeError arguments when a non-iterable location
or a broken iterator crosses a library frame in iteration.ts.

## Acceptance

Match CPython on valid and invalid locations, including metadata resets,
filenames and exact integers. Preserve existing exception handling.
