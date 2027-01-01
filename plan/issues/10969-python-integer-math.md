---
id: 10969
title: "Python AOT: support exact integer math and rational arithmetic"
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
related: [10617, 10965, 10352]
---

## Problem

The typed math functions were unavailable during staged execution of
CPython fractions.py. The original constructor and arithmetic functions
need math.gcd and exact binary64 ratios. Mixed division also returned
NotImplemented to the caller instead of trying the reflected operator.

## Implementation Plan

- Share exact index conversion and magnitude reduction for gcd and lcm.
  Use an integer square root for isqrt and half-integer powers, and
  preserve keyword arguments when lowering isclose.
- Share as_integer_ratio across numeric values and unbound descriptors.
  Use static method lookup for the numeric Supports protocols.
- Bind inherited initializers. Dispatch a distinct reflected method in
  Python's subclass order and propagate errors when both sides decline.

## Acceptance criteria

- Compare hook order, errors, wide values, dynamic operands and scalar
  subclass behavior with the bundled CPython 3.14.6 WASI guest.
- Run the original fractions and math cases on both Wasm backends and
  native ARM64 -O3 with the other Python changes integrated.
- Keep the strict whole-module results separate from selected tests.

## Resolution

On the combined tree 46 of 50 fractions cases and all 14 selected math
cases matched their original success IDs on all three targets. The
strict fractions run still stops during error reporting after the data
file fails to open. Invalid format arguments, the decimal digit limit
and three-argument pow still need work. The strict test_binop and
test_bool modules remain green. No changes to the upstream tests,
direct runner or accounting.
