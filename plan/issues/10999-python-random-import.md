---
id: 10999
title: "Python AOT: initialize random inside protected imports"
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
related: [10018, 10998]
---

## Problem

The CPython-only runner restores the original decorator after importing
the test module. Six suites that import doctest stop at this try/finally.
The first residual call rejected by mayRaise is the random module's
fixed-size state allocation, followed by initialization from host bits.

## Implementation Plan

- Track construction and seeding of a fresh generator in typedModule
  and Residual. Preserve reseeding and keep entropy at run time.
- Pass evidence for the specific call emitted by typedModule to the
  residual exception analysis. Keep rejecting unknown calls and invalid
  generator operations. Test the original random.py via both Wasm targets.
- Retry all six CPython 3.14.6 modules with the existing reference runner
  and record later failures separately from import failures.

## Acceptance

Importing random inside a protected suite succeeds, finally runs, and
explicit integer seeds produce the same output as the CPython guest.
No change to the original CPython tests or to their verdict criteria.

## Results

The protected import of all six original modules matched CPython on
linear Wasm, WasmGC and ARM64 -O3. All six full test modules now reach
doctest discovery, which still requires inspect.ismodule. These are
import successes only. The first implementation used helper functions
in random-code.ts. Tracking the adjacent assignment instead preserves
the existing generated code.
