---
id: 9639
title: "A version for whole numbers of a function that divides what it gets in a loop"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, compiler
language_feature: functions, numbers
goal: performance
related: [9569, 9224, 8891, 8892, 9320]
origin: "Project lead, 2026-12-25: improve guessing and proofs as far as possible; where values come from outside, guess from the structure inside, specialize, and fall back only where the assumption is wrong."
---

# #9639 — Whole-number versions

## Problem

A number from outside is an f64. `a % b` and `Math.floor(a / b)` between two of
them test at run time whether both are integers, divide as i64 and convert back,
on every pass of a loop. V8 sees int32s there.

ns per call through `run(n)` with arguments of unknown type, 2026-12-26, a11e0dec4e, 4-core cloud machine, Node 22,
wasm-opt level 3, the best of 40 rounds. "Bound" is the same function with `a = a & 0x7fffffff` in its source.

| | before | bound | V8 |
| --- | --- | --- | --- |
| `prime(1000003)` | 6,014 | 1,741 | 1,736 |
| `digits(987654321)` | 85 | 22 | 47 |
| `gcd(1071000, 46224)` | 57 | 24 | 8 |
| `sum(1000, 3)`, no division | 543 | 599 | 913 |
| a count with `i & 3`, no division | 505 | 534 | 280 |

So whole numbers pay for divisions, and for sums they do not.

## Implementation Plan

1. `analysis/divided-parameters.ts` finds the parameters that a division in a loop is computed from. It asks
   `integer-divisions.ts`, which knows how the front end writes them.
2. `passes/whole-number-versions.ts` copies such a function as `f$whole` and calls the copy first where these parameters
   are integers from 0 to 2^31 - 1. `f(a & 0x7fffffff)` tells the ranges of the program (#8891) what the copy gets, and
   they turn its divisions, variables and results into int32s. Nothing else is new for that.
3. A negative number is not whole here: `-6 % 3` is -0. The test compares bits, so that -0 keeps its sign too.
4. `parameter-guesses.ts` guesses a number where a division needs it, even if only one test stands before the loop.
5. `while (b)` asks `abs(b) > 0`, which told the ranges nothing, so the remainder by `b` kept its test for zero.
   `analysis/truth-tests.ts` knows that form, for the slot tests and for `word-operations.ts`, which had it for itself.
6. Shared, not copied: `canHaveVersions`, the size limit and the provenance of a version move to `function-versions.ts`.

## Acceptance criteria

- The functions above come near the bound, and those without a division stay as they are.
- The same answers as V8 for every pair of values of all kinds, with the numbers around 2^31, -0 and negative ones.
- No compact module grows. No loss for Octane, Acorn and test262.
- Quality: one pass and one analysis under 100 lines each, no second copy of a check that exists.

## Result

Same machine and method, 2026-12-26:

| ns per call | before | after (WasmGC) | after (linear) | V8 |
| --- | --- | --- | --- | --- |
| `prime(1000003)` | 6,014 | 1,779 | 1,688 | 1,736 |
| `digits(987654321)` | 85 | 22 | 22 | 45 |
| `gcd(1071000, 46224)` | 57 | 28 | 44 | 10 |

`gcd(i, 360)` called 20,000 times inside a program takes 190 µs instead of 1,348, from the proof of `while (b)` alone.

### No regressions

- `tests/issue-9639-whole-number-versions.test.ts`: 12 functions with every pair of 33 values, on both backends, answer
  as V8 does.
- 260 test262 files on the IR path: the same verdict for each as on the base.
- 387 tests in 17 files around the ranges: the same 22 failures with and without the change (#3760, #4150, #8891).

### Review

A reviewer with fresh context compared 3,340 random functions and 59 written ones with V8 and found no wrong answer.
Fixed after it: a function whose callers show int32s got a version all the same, which hid the proof and made one
program 2.1 times as slow and 4 times as large (now byte for byte as before); the analysis was quadratic in the writes
to one variable; a walk over loops and one over writes stood there again (`forEachInLoops` now, `usesOf`); the boundary
inventory lacked the new files.

What stays: a wrong guess costs its test. A program that only passes fractions to a loop of six divisions takes 8 %
longer, and one whose loop never reaches its division 81 instead of 49 µs for 20,000 calls.

## Not done

- Numbers that are compared with a counter, without a division: measured, no gain.
- Negative numbers take the f64 version.
