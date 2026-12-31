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

All in `src/ir/passes/check-loop-bounds.ts`:

- #10316 already adds the operands of a sum `offset + i` to what is checked, where the bounds alone leave a conversion.
  Where a loop has no integers even then, its factors are tried next (`factorsIn`): parameters behind sums, differences,
  products (`LIMITED_BY_OPERANDS`, which `unproven-bounds.ts` has) and variables with one definition (`throughSlot`). The
  check is the one for sizes from 0 to 16,383, which keeps a product of two sizes within int32.
- Both ways add their parameters by one function, `triedWith`, and "the one that saves more" is `moreSaving`, which was
  written twice.

### Acceptance

- Loops with a bound `n - 1` or `n + 1` compute their indexes as int32 for sizes up to 16,383, and answer what JavaScript
  does for any number `n`.
- No loop gets slower. Same bytes for programs without such a loop.
- Code quality: no second way to add operands, no new pass.

## Result

Node 22.24, linear memory, `optimize: 3`, four virtual cores, 2026-12-31, main c3ff185dab before and with this change, least
time of 15 runs:

| Program | before | now | V8 |
| --- | --: | --: | --: |
| 100 rounds over a grid of 400 × 400 | 144 ms | 33 ms | 39 ms |

- The 805 programs of `scripts/prepared-byte-identity.mts` give the same as before.
- 240 random functions with loops over two dimensions, 180 on linear memory and 60 standalone, answer what Node does in
  13,200 calls, with `-0`, fractions, negative numbers and NaN among the sizes.
- A nest that gets such a check is in the module twice, as with every check of #9659. Ten small functions of the review
  took 5,858 bytes, and 7,139 now.

### Review

A fresh reader compared 300 other functions with Node in 408,000 calls, with sizes around 16,383 and 2^31, `while` loops,
jumps and widths that change, and found no wrong answer. It found two ways in which loops got slower in the first version,
which looked for all parameters at once. Both are repaired, and each has a test:

- `b[i] = a[i * m] + b[i]` with 250,000 passes took 60 ms, not 32: the check for small sizes "saved more" than the one that
  only asks for an end, and then failed. So a loop that has some integers already is not asked for small sizes.
- `a[(p + i) & 7] + a[(q + u + i) & 7]` took 22 ms, not 14: with the parameters behind both sums there were more than two,
  and the check for `p` went too.

### Not covered

- Each access still compares its index with the length of the array, so the loop does not get vector code or threads. One
  comparison in front of the loop is the next step.
- A width that is no parameter, such as a field of an object, and grids with more than 16,383 columns.
- A nest that also reads by one counter alone, as in `a[y * n + x] * weight[x]`: it has some integers already.
