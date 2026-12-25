---
id: 9309
title: "A test bounds no variable that never changes, and == bounds none at all"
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
related: [8892, 9053, 9224, 9305]
---

# #9309 — what a test says about a variable

## Problem

```js
const measured = scan[x];
if (measured !== 0) z = ((184320 + measured) / (measured << 1)) | 0;
```

The ranges of integers follow the tests of a branch (#8892), with two gaps:

1. `==` and `!=` say nothing. So the divisor above can be 0, the quotient is an f64, and everything after it too.
2. Only the reads of a slot get the range that a test leaves. A variable that is written once has no slot: it is one value, with one range for
   all its users. So `if (n < 10)` says nothing about a `const n`.

## Implementation Plan

1. `src/ir/analysis/counter-bounds.ts`, `slot-tests.ts`, `value-ranges.ts`: a test has any relation of `NumberRelation`. `eq` bounds on both
   ways. `ne` takes away an end of the range, where the other side is one integer. NaN passes `ne`, and fails `eq`. The type
   `CounterRelation` and the function that filtered for it go.
2. `src/ir/passes/split-tested-values.ts`, a new pass in front of the ranges: a number that a branch compares gets a slot, written once behind
   its definition, and each arm that the test leads to reads it again. If one arm leaves, what follows the branch reads it again as well. The
   existing machinery does the rest: `slot-ssa.ts` puts the tests in front of the reads, `narrowIntegers` computes with the words, and
   `slotsToValues` takes the slots back.
3. Nothing is split for a comparison of uint32, which an index test is: slots are read with their sign, and the later passes look for the
   shape of that test.

Alternative that was tried: taking the slots back right behind `narrowIntegers`. It loses what the arm knows, so that `widenIntegers` keeps an
f64 there (banded-smith-waterman 1.41 times as long).

Acceptance: the loops in the tests have no f64; NaN, `-0`, fractions, the ends of the ranges and variables written behind their test answer as
in the JS engine, on both backends; one place knows which comparisons say something about a slot.

## Result

198 programs of the public benchmark set, WasmGC, best of three interleaved runs, 2026-12-25, against #9305. All answers are right.

- Tests for equality: 17 programs compile to other code. distance-stereo-reproject 0.97 → 0.47 ms, preemptive-ticket-dispatch 5.36 → 4.23 ms.
- Variables written once: 42 programs. freight-yard 3.47 → 1.77 ms, caption-widow-pagination 0.25 → 0.15, warp-sensor-track 1.34 → 0.88,
  scene-aabb-ray-candidates 14.1 → 11.1, and seven more by 5 to 13 %.
- Slower: dpll-cnf-sat 1.38 → 1.94 ms, because `-x` of an integer goes through f64 (#9320 repairs that), banded-smith-waterman 2.95 → 3.36,
  coverage-distance-transform 9.0 → 9.5, font-contour-coverage 3.38 → 3.54.

## Not in this issue

- The bound of a loop says nothing about a variable that never changes: `while (i < n)` leaves `n` as it is.
- A test that ends a function in front of the rest of it (`if (d === 0) return 1;`, outside of a loop) is a branch between blocks, which bounds
  nothing yet.
- A counter that starts over (`if (i === n) i = 0`) has no upper bound yet, because the ranges widen past `n` first.
