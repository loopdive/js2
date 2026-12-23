---
id: 8742
title: "BigInt division works bit by bit: divide by limbs"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
goal: ir-full-coverage
sprint: current
depends_on: [8377]
related: [8349, 8377]
---

# #8742 — BigInt division works bit by bit: divide by limbs

## Problem

`src/runtime/wasmgc/values/bigint-division-bodies.ts` (#8377) divides wide BigInts with one shift and one subtraction
per bit of the dividend. The answers are exact, but the cost is (bits of the dividend) × (limbs of the divisor):
262,144 by 131,072 bits takes about 9 s (measured by the review of #8377, 2026-12-23). `%` takes the same way. The text
of a wide BigInt has its own division by one limb and is not affected.

## Implementation Plan

- Replace the bit loop in `bigint-division-bodies.ts` by Knuth's algorithm D over the 32-bit limbs: normalize the
  divisor so that its top bit is set, estimate each quotient limb from the top two limbs of the remainder with
  `i64.div_u`, correct it at most twice, multiply and subtract, add back where the estimate was one too large.
- A divisor of one limb takes the short division alone.
- Reuse the limb helpers of `bigint-arithmetic-bodies.ts`; the signs, the zero divisor and the canonical result stay
  where they are.

## Acceptance criteria

- The division tests of `tests/issue-8377.test.ts` stay green, with new rows for the correction and the add-back step.
- The pair of 262,144 by 131,072 bits, measured before and after on one machine, is at least 20 times faster.
- No second division body: the bit loop is gone.
