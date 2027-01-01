---
id: 10965
title: "Python AOT: dispatch divmod and evaluate CPython decimal sources"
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
related: [10617, 10352, 10873]
---

## Problem

The evaluator used floor division and remainder separately for divmod.
That bypassed the dedicated numeric protocol. The official test_binop
module could not define Rat, and importing decimal failed inside the
original _pydecimal module.

## Implementation Plan

- Dispatch forward and reflected methods, preserving subclass priority
  and NotImplemented. Restrict decomposition to built-in numbers.
- Use Python rounding hooks, integer descriptors, exact modular powers
  and the supplied numbers.py hierarchy during evaluation.
- Share docstring extraction. Respect a replacement in sys.modules and
  format module names and source paths in diagnostics.

## Acceptance criteria

- Compare all original CPython 3.14.6 test_binop IDs against the WASI guest.
- Verify typed numeric inputs, scalar subclasses and failures on both Wasm backends.
- Exercise the original decimal sources and native ARM64 with -O3.

## Resolution

The strict checker matches all 12 test_binop IDs and 31 test_bool IDs on
both Wasm backends. Native test_binop, numeric probes and Decimal divmod
match guest output on ARM64 with -O3. These checks cover known integer
operands for three-argument pow. General runtime modular powers remain
unsupported. The full test_operator, test_statistics, test_fractions and
test_complex modules still have independent blockers.
