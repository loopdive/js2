---
id: 8965
title: "Comparing a typed array element that may be missing goes through f64 and NaN"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
goal: ir-full-coverage
sprint: current
related: [8891, 8997]
---

# #8965 — comparing a typed array element that may be missing goes through f64 and NaN

## Problem

An index outside of a typed array reads `undefined`, which is NaN for a comparison or a sum. So `KEYS[i] < key` is
`(i in KEYS ? f64(KEYS[i]) : NaN) < f64(key)` in the IR: the element and the key are converted to f64 although both are
int32, and the engine cannot tell that the index decides the comparison where the element is missing.

## Implementation Plan

- A new pass `src/ir/passes/fold-into-arms.ts` before `narrowIntegers`: an operator with an operand from an `if` moves into the arms where a
  constant arm decides it, so the expression becomes `i in KEYS ? KEYS[i] < key : false`. `narrowIntegers` then finds two
  int32. Where the other operand comes from such an `if` as well (`a[i] === a[k]`), that one moves into the remaining arm and
  the operator is folded into its arms in turn.
- What an operator answers for constants is `foldOperator` of `src/ir/passes/constant-fold.ts`, which now knows that NaN decides
  arithmetic and comparisons of f64 whatever the other operand is. The two functions that built the same constant become one.
- Which `if` may move is `movableBranch` of `src/ir/analysis/effects.ts`: it only reads, and nothing behind it writes what it reads.
  The last one runs in the same place, whatever it does. `branchOnOperands` (#8997) asks it too, for the test of the index of
  a store, which stands before the value that is stored. The other operand runs in one arm only, so it moves only where dead
  code elimination could drop it (`isSideEffecting`).
- A sum with an element ends in an `if` now: `n + BYTES[i & 63]` is the sum in one arm and NaN in the other. `LoopGrowth` (#8892), which
  bounds a sum by the passes of its loop, follows the arms that the ranges leave possible. `ValueRanges` names them for both.
- Not taken: an operator on the answer of a folded one, such as `a[i] - b[i] < 100`. Its operand is a number or NaN as before. Folding on
  would nest a chain of sums as deep as it is long; 300 of them did not compile within 90 s. #8964 computes such a number as an i64.

## Acceptance criteria

1. The loops in the tests that compare an element with an integer or with another element have no f64.
2. Comparisons and sums of missing elements answer as Node does, on both backends, also with a store, a write to a variable or a
   `break` between the element and its use, and with side effects and exceptions in the other operand.
3. Code quality: one definition of folding an operator, of moving an instruction and of counting uses, each used by at least two
   passes.

## Result (2026-12-24)

| Program (wasm.fyi), linear memory | Module before | now | Time compared with V8 before | now |
| --- | --- | --- | --- | --- |
| btree-index | 8,240 B | 7,634 B | 2.27 | 2.21 |
| lz77-codec | 30,943 B | 30,934 B | 0.94 | 0.95 |
| sha256-merkle | 4,732 B | 4,660 B | 0.80 | 0.80 |
| raytracer | 4,313 B | 4,317 B | 0.69 | 0.69 |

Measured in turn on a cloud container with other work on it, median of the ratios; a difference below 0.03 is noise. nbody-sim
does not change. The gain in btree-index is small, because its elements are still compared as f64 with the arguments of the
search; #8963 makes those integers.

Compile time does not change: functions of 100, 300 and 600 elements that are each compared once compile as fast as before, and
so does a chain of 300 sums. Random programs with side effects in the operands, both backends: 576 answers, all as in Node
or, for 4 of them, the same abort as before the change.

## Tests

`tests/issue-8965-missing-elements-in-the-arms.test.ts`: five loops without an f64, the shape of one of them, and 17 programs against the JS
engine on both backends. Each of the four guards of a move, taken out, makes a test fail.
