---
id: 11008
title: "Python AOT: give generator expressions the generator protocol"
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
related: [10876, 11007]
---

## Problem

The original test_genexps stops when doctest displays a generator inside a
dictionary. The generator expression iterator bypasses the suspension
protocol, including recursive entry checks and finalization on exceptions.

## Implementation Plan

- Lower the synchronous clauses to existing for, if and yield statements. Keep
  eager acquisition of the first iterator and lazy evaluation of later clauses.
- Preserve the bulk collection path for residual loops. Check that running,
  suspended and closed states agree between next, send, close and list.
- Exercise borrowed tuples, weak references and proxy iteration and compare
  original doctests with CPython 3.14.6 on both Wasm targets and ARM64 -O3.

## Implementation notes

Bind the first iterator as .0 in the generator frame. Use the same machine
as a generator function for both individual advances and full collection.
Track active loop iterators alongside bound exit methods so weak references
can distinguish suspended generators from released ones. Reuse scratch
tuples only for fresh tuple displays with non-retaining consumers.

The WASI reference reports "division by zero" for all 30 measured cases of
integer, wide and floating-point division, floor division and remainder.
Update the earlier prompt expectation against this reference. The proxy
uses the shared weak reference machinery and the exception hierarchy from
the pending base exception change.

## Acceptance

Match CPython on generator identity, inspection, exception propagation and
exhaustion. Count only complete original test IDs in the combined report.
