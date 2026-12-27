---
id: 9982
title: "Python AOT: else after for and while loops"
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
related: [9491, 9550, 9885, 9886]
---

## Problem

At be71ba27777fa, a one-line loop followed by `else: print(1)` was refused
at line 2 in all six trials (for and while, typed WasmGC, typed linear and
evaluated Python). A search should run the else suite on exhaustion,
including zero iterations, and skip it on break.

## Implementation Plan

- Parse the suite in `parser.ts`, sharing the else reader with if and try.
  Include it in both name analyses via the walker in `names.ts`.
- In `lower-statement.ts` and `loops.ts` use the existing IR labeled block for the exit
  past else, keeping continue on the loop. Combine the bindings from break
  with those after normal exhaustion. Keep the existing IR for plain loops.
- In `staged/loops.ts` preserve the exit reason until the loop consumes it.
  Handle for and while in one place. Keep refusing control transfers that
  cannot be represented in a residual loop.
- Compare output with CPython for nested loops, continue, early returns,
  exceptions, zero iterations and break. Check exported functions on both
  backends and loops left over after evaluation. Compare the bytes and
  output of nine existing fixture builds.

## Result

The parser validates break and continue in the surrounding loop context,
including inside else and across definition boundaries. Both translations
now keep exhaustion separate from break. The typed path uses an outer
block for the break target, so continue still performs the loop update.
A for target can be read after a break when the else suite returns.

- `tests/issue-9982-python-loop-else.test.ts` passed 17 of 17 cases,
  including resuming a generator in else on both typed backends and
  during evaluation, a named
  while condition and scope boundaries for classes and functions.
  Its output fixture comes from CPython 3.14.7.
- A local run on 2026-12-27 compared the four fixture functions on a grid of
  inputs with CPython. All 2,886 calls on each of WasmGC and linear agreed.
- Against be71ba27777fa, 94e41e06677ce2 and f723a4f38100e8, all nine
  existing builds (three typed programs
  on two backends and three evaluated programs) had identical Wasm and
  printed their expected output.
- Evaluation also takes a break under a condition that only the run knows (#10018
  made such breaks possible); `resumed` decides whether the else suite runs.
  The typed path supports it.
