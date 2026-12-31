---
id: 9973
title: "Python AOT: bit operators on run-time integers and booleans"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9491, 9550, 9885]
---

## Problem

At eb07acfabd11e the typed Python compiler refuses `(n >> 32) & 255` for an
integer parameter. The evaluator folds operations on constants but cannot
leave the same expression for the compiled program.

## Implementation Plan

- Translate integer masks and shifts in `src/frontend/python/bits.ts` with
  the existing core i64 operations. Keep the public int representation and
  overflow check in `numbers.ts`. Check negative counts before shifting and
  saturate large counts at the width of the exact integers.
- Dispatch from `lower-expression.ts` for binary and augmented assignments.
  Use the existing checked subtraction for inversion. Keep the operator
  classification in one place for constant folding and residual expressions.
- Test actual Wasm exports on both backends, including wide and signed inputs,
  Python's boolean result types, error paths and the integer boundary.
  Exercise a run-time tensor value under evaluation. Compare the three
  existing evaluated programs against the base bytes and expected output.

## Result

The typed compiler uses i64 for masks and arithmetic right shifts. Left
shifts multiply by an exact power of two, so no high bit can wrap before
the existing overflow check. Both backends keep the same function signatures.
The evaluator can now leave those operators in the compiled program.

- `tests/issue-9973-python-aot-bits.test.ts` covers both backends and evaluation.
- A local differential run on 2026-12-27 compared six operations on 2,096
  operand triples with CPython 3.14.7. For results outside the frontend's
  exact integer range the expected result was OverflowError. Values and
  exception classes matched in 12,576 of 12,576 calls on each backend.
- `evaluated/language`, `evaluated/tensors` and `nanogpt/generate` printed the
  expected text and had identical Wasm to eb07acfabd11e (3 of 3).
