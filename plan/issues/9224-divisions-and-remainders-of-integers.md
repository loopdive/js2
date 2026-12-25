---
id: 9224
title: "Remainders and rounded quotients of integers are computed as f64"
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
related: [8891, 8963, 8964, 9163]
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
---

# #9224 — remainders and rounded quotients of integers are computed as f64

## Problem

190 of the 198 programs of the public benchmark set (measured 2026-12-25) write `a % b` or `Math.trunc(a / b)` with integers. The front end
emits `a % b` as an `if`: its test asks whether both are integers that fit an i64, one arm computes `i64.rem_s`, the other one calls
`__fmod`. The range analysis (#8891) knows none of these instructions, and `Math.trunc` is an intrinsic that it does not know either. So the
result may be anything, and everything that follows from it stays an f64: an index gets a test whether it is an integer, a store to an
`Int32Array` converts by the bits of the f64, and a sum of a checksum is asked again whether it is an integer.

## Implementation Plan

1. **The ranges know the instructions** (`src/ir/analysis/operator-ranges.ts`, `value-ranges.ts`): the remainder, the conversions to and from
   an i64, `f64.copysign`, `&&` and `||` of two truth values, constants past the safe integers (the test compares with 2^63), and a rounded
   quotient. A result that can be `-0` has no range, as before: that is a truncated quotient or a remainder of a negative dividend.
2. **One form of each operation**: `src/ir/passes/math-operators.ts` turns the methods of `Math` that one instruction computes into that
   operator. `src/ir/analysis/integer-divisions.ts` recognizes the two forms of a division, for the ranges and for the pass.
3. **`src/ir/passes/divide-integers.ts`** runs in front of `narrowIntegers`. Where the ranges decide the test, it takes that arm. Where the
   result is an int32, it becomes `i32.rem_s` or `i32.div_s` of int32 operands, or the low half of the `i64.rem_s` for larger ones.
   `narrowIntegers` and `widenIntegers` go on from there: the result is a word, and the dividend may be an i64.
4. **Reuse**: `(a / b) | 0` already is an `i32.div_s` for a constant `b`. The same function now takes every divisor that is known to be
   positive. No second analysis of ranges is added, and none of words.
5. **Traps**: `i32.div_s` and `i32.rem_s` trap for a divisor of 0. They only stand where the range of the divisor excludes it, and
   `hoistInvariants` only moves one out of a loop if the divisor is a constant (`src/ir/analysis/speculation.ts`).

No change of the selector, of the front end or of a backend.

## Acceptance criteria

1. The loops in the tests over remainders and rounded quotients of integers have no f64.
2. `-0`, NaN, fractions, negative operands, a divisor of 0, and the bounds of int32 and of the safe integers answer as in Node, on both
   backends.
3. The programs of the benchmark set answer the same, and none gets slower beyond what repeated runs vary.
4. Code quality: one place knows the shape of each division, and the new pass only rewrites what the ranges have proven.

## Result

198 programs of the public benchmark set, WasmGC, shared 4-core cloud machine, Node 22, 2026-12-25. All answers are right.

| Time compared with V8 | with #9133, #8963, #8964, #9163 | with this issue too |
| --- | --- | --- |
| geometric mean | 2.72 | 1.64 |
| programs faster than V8 | 13 | 56 |

No program got slower when the slower ones were timed again.

## Not in this issue

- A remainder of a negative dividend may be `-0`. A checksum `h = (h * 31 + x) % m` over elements that may be negative keeps its f64 (#9277).
- A value that may be a missing element (NaN) keeps its test.
- A counter that starts over at the end of a ring (`if (++i === n) i = 0`) has no upper bound yet.
