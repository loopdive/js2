---
id: 10607
title: Return proven numbers without boxing on a successful branch
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A trace of the native code on 3700aada43 with the numeric index and
optional number changes still counted 500 calls to the number boxer
per 1,000 reads alternating between Array and Uint8Array. The success
arm of the element read proves that its number equals itself. It is
boxed only to be tested for undefined and converted back to a double.

- Extend the final placement of number boxes in src/ir/passes/sink-boxed-numbers.ts.
  Reuse its candidate scan and the packed control flow helpers. Recognize
  a direct numeric return with the exact same value in the test and the
  conversion. Only a terminal choice may expose its number this way.
- Keep the fallback and every effect. An intervening operation, a different
  value, a NaN, a suspension or an observable box must keep its old path.
  Keep recognition separate from editing and avoid another walk for
  functions without boxes.
- Check emitted code and behavior on WasmGC and Linear, including signed
  zero, a missing element, a hole, and the general getter. Compare native
  binaries with and without the numeric index change and the new return.
  Reject a speedup confined to the instrumented build.

## Result

Box placement and direct returns now share one scan and one packed edit.
Guard the logical type of the miss as well as the join. A string flowing
through an externref join exposed the need for this check in review.
The instrumented mixed loop now has no calls to the number boxer.
Typecheck, lint and 81 tests in five suites passed.

Against 3700aada43 alone, Array alternating with Uint8Array took 18.7%
less time in the median paired comparison. On top of PRs 10331 and 10337,
the additional saving was 7.8% with Array alternating with Float64Array
and 8.9% with half of indices out of bounds. Each won 24 of 24 pairs.
The two fast-deep-equal controls had unchanged machine instructions.
Node 24.24.0 and compiled Bun 1.5.0 still lead these warm loops.
