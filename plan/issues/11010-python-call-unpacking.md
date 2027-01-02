---
id: 11010
title: "Python AOT: preserve errors and argument ordering in unpacked calls"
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
related: [11008, 11007]
---

## Problem

The official test_extcall stops at a starred UserList. The IndexError
from its backing list is converted to a compiler diagnostic on leaving
the library frame. It must reach the consuming iterator.

## Implementation Plan

- Preserve sequence exception arguments at library boundaries.
- Compare star and mapping expansion order and failures with the WASI
  guest. Keep exceptions from actual user iterators and mappings.
- Preserve keyword-only counts in binding diagnostics, accept strings
  including subclasses and check id's positional-only contract.
- Verify displayhook for expression statements nested in single-mode
  compound statements against CPython's interactive behavior.
- Rerun the unmodified test_extcall and regression modules on both Wasm
  backends and on native ARM64 -O3.

## Acceptance

Match CPython on unpacked calls across user-defined and builtin callables.
Compare complete test IDs and keep incomplete runs separate.

## Result

Unpacked calls preserve the distinction between an isolated positional
star and list extension. Mapping merges detect duplicates before reading
the duplicate value. Bind from a copied mapping when string subclasses
can run user code. The evaluator now dispatches displayhook at the point
of expression execution and retains sequence exception arguments.

Seven guest comparisons exercise both Wasm backends and ARM64 -O3.
With the preceding Python changes through #10772, the original CPython
3.14.6 test_extcall passes all 148 examples as a single unittest ID.
The isolated branch still needs the earlier Python unittest support.
