---
id: 9337
title: "Prove indexes into tables whose size is known only at run time"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [8369, 9237, 9238]
depends_on: [9238]
loc-budget-allow:
  - src/ir/analysis/index-bounds/values.ts
---

# #9337 — Prove indexes into tables whose size is known only at run time

A table in one plain array, `d[y * width + x]`, was a vector only if its size is constant. With `width` and `height`
from the running program the proof of #9238 knew nothing about a product, and the array became a hash table, as did
one whose size is a parameter, and the sieve `for (let j = i * i; j <= n; j += i) d[j] = 0`.

## Implementation Plan

All in the pure proof of `src/ir/analysis/index-bounds/`, which the vectors of the Prepared path ask:

- `linear.ts` (new): a product of integer variables is a quantity of its own, in whatever order it is written;
- `definitions.ts` (new): a name stands for what it was declared with, as `size` in `const size = width * height`;
- `tables.ts` (new): `row * width + column < width * height` if `row < height` and `column < width`, also for tables
  of tables;
- `proof.ts`: a claim about a parameter is asked of what every call in sight passes (`passedArguments` of
  `calls-in-sight.ts`, as the types of parameters already do);
- `claims.ts`, `conditions.ts`: strict claims, `least < greatest + k`, so that `j < n` also counts when `n` is no
  integer.
- Reused and removed: `operatorOf` and `withoutOffset` replace three copies of reading `x + k`; `bitwiseRange` replaces
  `greatestOf`; one `provenWithItself` serves loops and functions.
- Quality: one concern per file, no program shape spelled out.
- Correct if random programs answer what the JS engine does on both backends.

## What is easy to get wrong

Two reviews with fresh context found these; each has a test.

- Products of fractions depend on their order: `3 * 10 * 0.1` is 3, `0.1 * 3 * 10` is more. Only integers count.
- Rounding moves a sum past a fraction but not past an integer. `n + 1 <= 2` does not say `n <= 1`.
- A bound says nothing about NaN. The height of a table has to be an integer too.
- The default of one parameter may overwrite another: `function f(w, h = (w = 2.5))`.
- A closure may read a name after its operands have changed.
- `least` and `greatest` of a claim may be the same variable: `i - 1 < length` says nothing about `i`.
- `const w = q * w` is a program, and ten names squared one after the other are 1024 factors.

## Results

Milliseconds, best of 16 runs, one process each, 2026-12-25, cloud container, standalone. Before is `3c6d754af` (#9238).

| Program | Before | After | V8 |
| --- | --- | --- | --- |
| all shortest ways, 120 nodes | 51.4 | 7.9 | 4.3 |
| blur, 120 x 120, 40 rounds | 59.6 | 9.2 | 2.7 |
| longest common subsequence, 840 | 43.4 | 19.0 | 15.9 |
| product of matrices, 120 | 13.0 | 8.7 | 4.3 |
| sieve to 480,000 (a vector before too) | 17.7 | 8.9 | 13.9 |

Still hash tables: a table whose width is a parameter of the module's entry, which may be a fraction, and one that
stores `Math.max(d[i], 1)` of its own elements (another change is open for that). In functions with more than about 15
loop nests over tables the proof reaches its limit and gives up.
