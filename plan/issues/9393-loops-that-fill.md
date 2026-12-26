---
id: 9393
title: "Lay out new Array(n) that a loop fills as a vector of numbers"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [8369, 9237, 9238, 9337, 9377]
depends_on: [9377]
---

# #9393 — Lay out `new Array(n)` that a loop fills as a vector of numbers

`const d = new Array(n); for (let i = 0; i < n; i++) d[i] = …` was a hash table of the realm, about ten times slower than
the vector that `[]` and a loop of pushes, or `new Array(n).fill(0)` (#9377), become.

## Implementation Plan

Two things tell this array from the filled one. As a vector it takes the memory of all `n` numbers at once, which the
array of the realm does not. And it starts with holes, which a vector holds as NaN.

- `src/shared/sized-arrays.ts` (was `filled-arrays.ts`) names both shapes: `isSizedArray`, and `isFilledAtOnce` for the
  one with a `fill`.
- `src/ir/dynamic/sized-vectors.ts` (new) answers the two questions with the index proof (#9238):
  - `isWorthItsMemory`: the array has at most 2^20 elements, the limit that a store past the end has too, or a loop
    behind it in the same block counts by one up to its length, stores under its counter each time, and no `return`,
    `throw` or labelled jump leaves before. Such a program fills all places anyway.
  - `startsWithoutHole`: the first code that names the array is a loop that counts from 0 to its length and does nothing
    with it but store a number under its counter, each time.
- Any other array is one with gaps, as #8369 has them: a read is proven only where ToNumber is all its user applies.
- `index-bounds/proof.ts`: `isShortAfter` asks about the length behind a statement. `new Array(n)` throws unless `n` is
  an integer and not negative, so both hold behind it. A store below the length does not change the length.
- `arrays/sized-vector-lowering.ts` fills the holes with NaN.
- Quality: no second kind of vector, no second proof. `codeBehind` is shared with `surePushes`, and the call of a vector
  helper with the methods.

## What is easy to get wrong

- `continue`, a second step of the counter, a store under a condition or a start at 1 leave holes.
- A `var` is visible in a handler outside the block that the loop did not finish.
- `d[i] = a[i]` stores `undefined` where `a` is shorter.
- `const d = new Array(4e9); d[2] = 5` is no problem for the realm, and too much for a vector.

## Limits

- A call in the loop that throws ends it early. Then the memory was taken for nothing, and an array of some hundred
  million elements traps.
- A short array of which hardly any element is used costs its whole size, as it does in V8.
- In a JavaScript file an array that is passed to a function keeps the hash table: TypeScript says `any[]`, and
  `element-locals.ts` follows an array only inside its function. The same is true of `new Array(n).fill(0)`.
- An allocation for `n + 1` elements does not say that `n` is an integer.

## Results

`run(120)`, milliseconds, the best of 16 runs in processes of their own, 2026-12-25, against the state of #9377:

| program                | V8    | standalone before | standalone | linear before | linear |
| ---------------------- | ----- | ----------------- | ---------- | ------------- | ------ |
| 256 counters           | 0.78  | 9.20              | 0.87       | 9.46          | 0.77   |
| sums of a prefix       | 26.66 | 125.26            | 44.36      | 112.46        | 33.89  |
| filled, then summed up | 19.24 | 122.51            | 14.68      | 110.95        | 7.93   |

- A review with a fresh context found two mistakes that 309 random programs had not: a read in the head of the loop
  (`for (let i = 0, t = d[2]; …)`) sees the holes, and a loop that a `return` ends early does not fill a long array.
  Both are fixed and tested.
