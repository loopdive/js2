---
id: 10876
title: "Python AOT: validate comprehension targets and locate iterator errors"
status: done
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
related: [10865, 10873]
---

## Problem

The parser accepts a comprehension on the left of an assignment and
diagnoses augmented assignment using an internal node kind. Iteration
errors point to the whole comprehension instead of its iterable.

## Implementation Plan

Use one target diagnostic for list, set, dict and generator expressions.
Carry both ends of a parser error into SyntaxError without losing source
text or changing declaration errors. Reuse the iterable node already held
by each clause when advancing its iterator. Compare compile diagnostics
with the CPython 3.14.6 guest and run the original test_dictcomps on
Linear and WasmGC with the pending traceback work.

## Verification

The standalone project checks passed 140 tests across nine files.
Guest comparisons cover the four comprehension forms, Unicode and
multi-line offsets, nested targets, deletion and chained assignments.
With the pending Python PRs, both direct backends matched all 10
test_dictcomps IDs without altering the driver or enabling a skip override.
The separate list, set and generator suites import doctest and still
stop in asyncio.constants at enum.auto.
