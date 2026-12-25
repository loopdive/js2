---
id: 8964
title: "An integer past int32, or one that may be NaN, is computed as an f64 and converted for each index"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arithmetic
goal: ir-full-coverage
sprint: current
related: [8851, 8891, 8963, 8965]
# 2026-12-24: the i64 operators are eleven new members of the two operator unions, and each needs its row in the verifier.
# Neither file has another place for them.
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
---

# #8964 — an integer past int32, or one that may be NaN, is computed as an f64 and converted for each index

## Problem

`narrowIntegers` computes a number as an i32 where that holds it. The search of btree-index has two kinds of integers that an i32 does
not hold:

```js
const base = node * 16;                 // node is an int32, so base can pass 2^31
while (idx < 15 && NODE_KEY[base + idx] < key) idx++;
```

- `base + idx` is an integer that f64 holds exactly, but no int32. It is computed as an f64, and each access asks whether it is an
  integer (`trunc(x) == x`), converts it and compares it with the length.
- An element of a typed array that may be missing is an int32 or NaN. A sum with it, or a comparison, is one of f64.

## Implementation Plan

- `src/ir/analysis/integer-range.ts`: a `NumberRange` is a range of integers that may have NaN beside it. `IntegerRanges` finds it for each
  value by the same fixpoint. `rangeOf` still answers integers only. It knows more of them: behind `if (x < 100)` a number that may be
  NaN is an integer, since no comparison holds for NaN.
- `src/ir/analysis/wide-values.ts` decides which numbers and variables are computed as an i64: integers that f64 holds exactly, or NaN, that
  no user takes as an f64. As in `WordValues`, a least fixpoint looks for a reason against it.
- NaN is the i64 `-2^62`. Adding a number of the program to it leaves it far below the safe integers, and a signed comparison
  answers `false` for it on the one side by itself. `WideValues` refuses what would lose it: a product, a difference or a sum of two
  numbers that may both be NaN, a step past 2^40, and a sum that each pass of a loop adds to again.
- `src/ir/analysis/index-conversions.ts` finds the conversions that only make an index. The test `trunc(x) == x && i32(x) < length`
  becomes one unsigned comparison of the i64, which is false for NaN and for a negative index too.
- `src/ir/passes/widen-integers.ts`, behind `narrowIntegers`, rewrites a function. It asks `ProgramRanges` for the ranges, which both
  passes share.
- `src/ir/passes/rewriting.ts`: what `narrowIntegers`, `widenIntegers`, `foldIntoArms` and `branchOnOperands` each did for
  themselves, namely to rewrite the nested buffers of a function and keep what stays, to give the arms of an `if` other values, and to
  emit new values.
- Reused: `usesOf` moves from `word-values.ts` to `function-uses.ts`, `decidedComparisons` comes out of `slotTestsOf`, and
  `numberComparisonOperator` answers for i64 too.
- Eleven i64 operators in `IrBinop` and `IrUnop`, which both backends already emit as they are.

## Acceptance criteria

1. The loops in the tests over an index past int32 and over elements that may be missing have no f64.
2. Every comparison, bitwise operator, rounding and access of such numbers answers as Node does on both backends, with either side
   missing, at the ends of int32, and with `-0`.
3. btree-index reaches V8, and none of the other five programs gets slower.
4. Code quality: one notion of a range, one of a use, and one of a decided condition, each shared with `narrowIntegers`.

## Result (2026-12-24)

Time on linear memory compared with V8 running the same JavaScript, median ratio of modules run in turn, below 1.0 is faster than V8.
"Before" is main with #8963, #8965 and #8998.

| Program | Before | Now |
| --- | --- | --- |
| btree-index | 2.00 | 1.01 |
| lz77-codec | 0.78 | 0.68 |
| sha256-merkle | 0.66 | 0.66 |
| raytracer | 0.65 | 0.66 |
| nbody-sim | 1.05 | 1.05 |

The module of btree-index is 6,521 bytes instead of 6,898. A difference of 0.03 is noise.

In the runs above all modules shared one process, where V8 took longer for the JavaScript of lz77-codec than it does alone. Measured
again with each module and the JavaScript in processes of their own, behind the fixes of the review, #9055, #9133 and main of that day:
btree-index 0.99, sha256-merkle 0.73, raytracer 0.70, nbody-sim 0.86 and lz77-codec 1.09. The counters of lz77-codec have no bound that
this analysis knows, which is #9163.

## Tests

`tests/issue-8964-integers-past-int32.test.ts`: five loops without an f64, four that keep it, and 33 programs against the JS engine on both
backends.

## Review

A review with fresh context found programs with a wrong answer and mistakes that no test noticed. What it found is fixed:

- A missing element stored to an integer array was taken as in range, although it becomes 0 there. `storedRange` knows that now.
- A variable whose read has no range, behind a `switch`, a `try` or a `for-of`, became an i64 where its reader expected an f64. It
  stays an f64.
- Finding the writes inside loops visited nested loops once for each loop around them, so the compile time grew with the square of the
  depth. It is one walk now.
- Rewriting nested buffers and emitting new values was written four times. It is `rewriting.ts` now.
- Of the 23 deliberate mistakes tried, three pass the tests. Two change no answer: they take more comparisons as i64, or allow
  a length below 1. In the third the range of a uint32 result is not read as int32, which no program was found to notice.

1,200 random programs with elements that may be missing, integers past int32 and calls answer as Node does.
