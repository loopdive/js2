---
id: 10681
title: "The check in front of a loop also asks for the numbers an index is computed from"
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: loops
es_edition: multi
goal: performance
sprint: current
parent: 8599
related: [8599, 9566, 9659, 10316]
assignee: "ttraenkler/claude-loop-threads"
---

# #10681 — The check in front of a loop also asks for the numbers an index is computed from

## Problem

A loop over a grid without its border tests every index of every pass, although #9659 checks the bounds in front of it:

```ts
for (let i = 1; i < n - 1; i++) for (let j = 1; j < n - 1; j++) b[i * n + j] = 0.25 * (a[(i - 1) * n + j] + …);
```

The check asks whether `n - 1`, the bound, is a whole number. That says nothing of `n`, and so `i * n + j` stays an f64
that each of five accesses converts and compares. A grid of 400 × 400 takes 144 ms for 100 rounds, V8 takes 39 ms.

## Implementation Plan

| Change | Where |
| --- | --- |
| #10316 already adds the operands of a sum `offset + i` to what is checked, where the bounds alone leave a conversion. It now looks through sums, differences and products (`LIMITED_BY_OPERANDS`, which `unproven-bounds.ts` has) and through variables with one definition (`throughSlot`) | `withOperands`, before `withOffsets`, in `src/ir/passes/check-loop-bounds.ts` |
| Both checks for whole numbers are tried with those operands: any int32, and a size up to 16,383, which a product needs | `best`, same file |
| "The one that saves more" was written twice, and would have been a third time: `moreSaving` | same file |

As before, only parameters are added, two at most, and only if the ranges show in a trial that this saves a conversion.

### Acceptance

- Loops with a bound `n - 1` or `n + 1` compute their indexes as int32, and answer what JavaScript does for any number `n`.
- Same bytes for programs without such a loop.
- Code quality: no second way to add operands, no new pass.

## Result

Node 22.24, linear memory, `optimize: 3`, four virtual cores, 2026-12-31, main c3ff185dab before and with this change, least
time of 15 runs:

| Program | before | now | V8 |
| --- | --: | --: | --: |
| 100 rounds over a grid of 400 × 400 | 144 ms | 33 ms | 39 ms |

- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes.
- 240 random loops over two dimensions, 180 on linear memory and 60 standalone, with bounds, widths and indexes of `n`, `m`
  and sums, differences and products of them, answer what Node does in all 13,200 calls. `n` and `m` are also `-0`,
  fractions, negative and NaN.

### Not covered

- Each access still compares its index with the length of the array, so the loop does not get vector code or threads. One
  comparison in front of the loop is the next step.
- A width that is no parameter, such as a field of an object.
