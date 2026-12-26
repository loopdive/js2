---
id: 9320
title: "A negation, Math.abs, Math.min and Math.max of integers are computed as f64"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arithmetic
goal: ir-full-coverage
sprint: current
related: [8891, 9224, 9277, 9309]
---

# #9320 — `-x`, `Math.abs`, `Math.min` and `Math.max` of integers

## Problem

`narrowIntegers` and `widenIntegers` compute sums, differences and products of integers as i32 or i64. `-x` is an `f64.neg`, which has no such
form: `x` is converted to f64, negated and converted back with `i32.trunc_sat_f64_s`. `Math.abs`, `Math.min` and `Math.max` are the same.
Since #9309 more variables are i32, so more negations need both conversions: dpll-cnf-sat went from 1.38 to 1.94 ms.

## Implementation Plan

1. `src/ir/passes/integer-math.ts`, a new pass in front of `divideIntegers`, with the ranges that one gets: `-x` becomes `0 - x` where the answer
   has a range, which it only has if it is an integer and nobody can tell its zero from `-0`. The other three become a comparison and a
   `select`, where their operands are int32. The existing passes make integers of these.
2. `abs(x) > 0` stays, because that is how the truth of a number is asked for, and `narrowIntegers` makes one test of it. The question whether
   an instruction is that test moves from `WordValues` to `WordOperations`, where both ask it.
3. `src/ir/analysis/number-choices.ts` knows the shape of such a choice. A `select` has the range of both of its arms, and hands both zeros on. So
   a number between two bounds would lose them, and a magnitude would tell the zero of its operand. The ranges and the analysis of zeros
   ask there what the choice stands for.

Alternative: integer forms of the four operators in `WordValues` and in `wide-values.ts`. That is two more cases in every question of both
analyses, where one rewrite in front of them does.

Acceptance: the loops in the tests have no f64; zeros with a sign, NaN, fractions, the bounds of int32 and uint32 answer as in the JS engine, on
both backends.

## Result

198 programs of the public benchmark set, WasmGC, best of three interleaved runs, 2026-12-25, against #9309: 29 programs compile to other code
and take 0.86 times as long (geometric mean). dpll-cnf-sat 2.01 → 0.66 ms, weighted-keyframe-interpolator 3.99 → 2.06, supply-bill-materials
0.29 → 0.17, lifting-wavelet-image-denoise 3.59 → 2.61, music-voicing-path-selection 361 → 270. fenwick-latency-quantiles 8.12 → 8.58. All
answers are right.
