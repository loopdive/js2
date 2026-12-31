---
id: 9639
title: "A version for whole numbers of a function that divides what it gets in a loop"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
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
2. `passes/whole-number-versions.ts` makes two bodies of such a function, `f$whole` and `f$general`, and `f` calls the
   first where these parameters are integers from 0 to 2^31 - 1. `function-versions.ts` builds that choice for the guessed
   kinds too (`choosing`). `f(a & 0x7fffffff)` tells the ranges of the program (#8891) what the copy gets, and
   they turn its divisions, variables and results into int32s. Nothing else is new for that.
3. A negative number is not whole here: `-6 % 3` is -0. The test compares bits, so that -0 keeps its sign too.
4. `parameter-guesses.ts` guesses a number where a division needs it, even if only one test stands before the loop.
5. `while (b)` asks `abs(b) > 0` or `0 < abs(b)`, which told the ranges nothing, so the remainder by `b` kept its test for zero.
   `analysis/truth-tests.ts` knows that form, for the slot tests and for `word-operations.ts`, which had it for itself.
6. A function that calls itself, also by way of others, gets none: each call would need the stack of two functions.
7. Shared, not copied: `canHaveVersions`, the size limit and the provenance of a version move to `function-versions.ts`.

## Acceptance criteria

- The functions above come near the bound, and those without a division stay as they are.
- The same answers as V8 for every pair of values of all kinds, with the numbers around 2^31, -0 and negative ones.
- No compact module grows. No loss for Octane, Acorn and test262.
- Quality: one pass and one analysis under 100 lines each, no second copy of a check that exists.

## Result

ns per call through `run(n)` with arguments of unknown type, 2026-12-31, main 21720db28b with #9660, 4-core cloud
machine, Node 25, before and after | WasmGC | linear:

| | before | after | V8 |
| --- | --- | --- | --- |
| `prime(1000003)` | 12,817 / 14,499 | 3,181 to 4,235 / 3,185 to 4,230 | 3,606 to 4,866 |
| `gcd(1071000, 46224)` | 186 / 196 | 101 / 109 | 115 to 206 |
| `digits(987654321)` | 146 to 228 / 184 to 281 | 134 to 194 / 141 to 182 | 180 to 241 |

`digits` varies too much between runs to call it a gain on WasmGC. The loops of #9660 and #9680 do not change.

Simplified on the way: the truth of a number had a form of its own in `word-operations.ts`, which missed `0 < abs(x)`;
the test of what can have versions and their provenance stand once.

### No regressions

- `tests/issue-9639-whole-number-versions.test.ts`: 12 functions with every pair of 33 values, on both backends, answer
  as the engine does; the same for the functions of #9569.
- 210 tests around the ranges, the divisions and the loops pass, after the merge of main too. The 22 failures in
  `issue-10374-direct-string-identities` are the same on main 21720db28b.
- `check:speed` against the commit before: the code of Acorn on both backends and of five Octane programs is identical,
  crypto takes 7.79 instead of 7.74 ms.
- 276 files of test262 on the IR path (Math, number loops, remainders, arrays) all pass.
- A program that divides in loops builds the ranges of the program once more: 1.2 % of the compile time for Acorn with
  one such function. Without one the pass costs 5 ms over two compiles of Acorn.

### Review

A reviewer with fresh context compared 1,156 random functions on 23 × 23 values each, on both backends, and 33 written
ones with Node and found no wrong number. It found that a function that calls itself ran out of stack at half the depth,
hence point 6. Also fixed: two helpers of `NewValues` and the list of writes stood there again, the entry was built by
hand instead of as for #9569, the receiver of a method was not read first any more, two analyses imported each other.

Left as they are: the role `parameter-guess` of the versions, since that they are, and `dividedParameters` for the
original and for its version, which are two functions.

## Not done

- Numbers that are compared with a counter, without a division: measured, no gain.
- Negative numbers take the f64 version.
