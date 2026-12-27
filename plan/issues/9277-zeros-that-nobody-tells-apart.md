---
id: 9277
title: "Integers that may be -0 are computed as f64 although nobody can tell"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arithmetic
goal: ir-full-coverage
sprint: current
related: [8891, 8963, 8964, 9224]
---

# #9277 — zeros that nobody tells apart

## Problem

```js
h = (h * 31 + x) % 16777213;   // x may be below zero
```

The remainder is `-0` for some dividends below zero. No integer has that value, so the range analysis (#8891) has no answer for the
remainder, for `h`, and for everything that is computed from it: each step converts to an i64 and back, copies a sign and tests at run time
whether its operands are integers. The same holds for `-x`, for a product of which one factor can be 0 and the other one negative, and for
`Math.trunc(a / b)` below zero.

Almost no program can tell. It adds to the number, compares it or takes its bits, and all of these treat both zeros alike.

A second gap: `(a / b) | 0` had the range of all int32, although the range of the quotient is known.

## Implementation Plan

1. **New analysis `src/ir/analysis/zero-signs.ts`** (`ProgramZeros`): which values of a program may be `-0` or `0` without anyone telling the
   difference. It starts at the users that tell them apart (`1 / x`, a function outside the program, a box, an answer to the host) and goes
   back to where the number comes from: operands, slots, globals, number buffers, parameters and results of functions with known callers.
   What no such user reaches is alike. Fail-closed: an instruction that the analysis does not name tells its operands apart.
2. **The ranges ask it** (`value-ranges.ts`, `operator-ranges.ts`): for a value whose zeros are alike, the range has the integer 0 for both. That
   gives a product, a negation, a truncated quotient and a remainder below zero a range. The range of an i32 or i64 remainder was cut off
   at 0 for no reason; it is the full one now.
3. **`divide-integers.ts`** divides negative integers too, except for a floored quotient: an integer division rounds towards zero.
4. `(a / b) | 0` gets the range of the truncated quotient.

Nothing else changes: the passes that make i32 and i64 of a value follow from its range.

**Correctness criteria:** where a program can tell, it gets `-0` as in the JS engine; both backends; random programs that look at zeros in some
places and not in others.

**Quality criteria:** one module for the analysis; `number-places.ts` alone knows which instructions write and read globals, buffers,
parameters and results, for the ranges and for this analysis; no new flag on a range, no second list of what an operator does with its operands
beside the one of this analysis.

## Result

(numbers below: 198 programs of the public benchmark set, WasmGC, shared 4-core cloud machine, Node 22, 2026-12-25)

Geometric mean of the time compared with V8: 1.64 with #9224, 1.45 with this change. 69 programs are faster than V8, 56 before. All answers are
right.
