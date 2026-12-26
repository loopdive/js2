---
id: 9766
title: "Revisit changed parameter versions when kind tests expose another result"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9569]
---

## Implementation Plan

Replace the fixed pair of simplifications in guess-parameters.ts with a
bounded worklist over the changed versions. Reuse the same worklist for
calls whose result has just acquired a native representation. Keep the
existing entry guard, general function, return validation and invalidation
of callers. Skip empty batches.

A chain of numeric tests should yield a native numeric return without
intermediate boxing. Test that on generated Wasm and compare observable
conversions against JavaScript with both backends. Check the effect on
the full Acorn benchmark and the cost of the new rounds.

## Results

The pass revisits only changed bodies for up to eight simplifications
per batch of new versions or rewritten calls. A stable body leaves the
batch and the limit leaves any remaining dynamic checks intact.

Before Wasm optimization the recursive test changed from an eqref
result with eight boxing and four unboxing calls to an f64 result with
only the recursive call. The module shrank from 155,443 to 155,420 bytes.
The new code generation assertion fails on the parent. Both backends
pass the conversion test. Four existing tests fail on both revisions
during AST conversion on an assignment of a dynamic value to numeric s.

On Acorn 8.16.0 the first two rounds changed ten of ten versions and
one of ten respectively. The third round visited that one version and
stopped. After call rewriting two changed bodies stabilized on the next
visit. In three alternating pairs the pass took 265.8 vs 264.8 ms median
elapsed and 261.0 vs 260.6 ms thread CPU. The difference is within noise.

The regular standalone binaries matched the parent byte for byte before
optimization (1,844,605 bytes), at O3 (1,654,489 bytes) and with the
external esbuild and Axios profile at O3 (1,813,330 bytes). The corpus
matched 23 ASTs, 41,890 tokens including EOF and two API cases. All 522
mutation cases passed both before and after O3.

Six alternating groups on Node 26.15.1 ARM64 with 84 warmups and 540 timed
self-parses per lane gave median wall and thread CPU times in milliseconds
of 3.46 / 3.46 for V8, 7.54 / 7.53 for O3 and 6.05 / 6.04 with the profile.
Paired wall ratios ranged from 2.07 to 2.30 and 1.62 to 1.83 respectively.
The self-parse was held out of training. No Acorn runtime gain is claimed.
