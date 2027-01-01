---
id: 10972
title: "Python AOT: compile the full CPython fractions test module"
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
related: [10617, 10965, 10969]
---

## Problem

The original fractions tests need packaged UTF-8 data, integer conversion
limits, Python 3.14 ternary power dispatch and format specifier checks.
These four cases prevented a whole-module pass.

## Implementation Plan

- Pass data from the pinned library snapshot into the evaluator's existing
  virtual filesystem in check-cpython-aot.mjs and python-program.ts.
- Keep the decimal conversion setting on the evaluator. Check valid digit
  sequences in number-text.ts and check the magnitude before rendering.
- Share reflected operation ordering in numeric-operators.ts. Validate
  the format argument before dispatch.

## Acceptance criteria

- Compare individual probes with CPython 3.14.6. Reject unsupported
  runtime text conversions if a nondefault digit limit would be ignored.
- Compare complete test_fractions, test_bool and test_binop results on
  both Wasm backends with the guest. Compare ARM64 -O3 fractions output
  with the verified Wasm result on the same integrated tree.

## Resolution

The integrated Python tree including issues 10965 and 10969 passed all
50 fractions, 31 bool and 12 binop cases on both Wasm backends. Native
ARM64 -O3 matched all 50 fractions cases. No upstream tests or expected
outcomes were modified.
