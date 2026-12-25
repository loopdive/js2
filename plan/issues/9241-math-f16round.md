---
id: 9241
title: "Prepared path: Math.f16round"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
es_edition: ES2025
goal: ir-full-coverage
sprint: current
related: [7566, 8402, 8996, 9126]
# 2026-12-25: one signature row and one provider row, beside those of the other 33 Math intrinsics.
loc-budget-allow:
  - src/ir/runtime/manifest.ts
---

# #9241 — Math.f16round

## Problem

`Math.f16round` (§21.3.2.17) was the last function of `Math` that the Prepared path refused. A program that calls it
ended at the run-time abort, and `Math/f16round/value-conversion.js` (ES2025) failed.

## Implementation Plan

- A dialect body in `src/stdlib/math/rounding.ts` beside `round` and `sign`. It adds a power of two whose neighbours
  are as far apart as the binary16 values at the argument, and takes it away again: one rounding, ties to even.
- A row in the shared table `NUMERIC_MATH_METHODS` and in the intrinsic's vocabulary, as for every library member. The
  direct call, the call through the value and the computed key follow from the table.

Acceptance criteria: the file passes; the values agree with node, halfway cases included; no arm of its own anywhere.

## Result

The file passes. With it every function of `Math` has a form, so the tests of issue 8402 on an unwritten member name
one that does not exist (`Math.unheld`).

Tests: `tests/issue-9241-math-f16round.test.ts`.
