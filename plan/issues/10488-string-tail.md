---
id: 10488
title: Keep only the last nonempty piece for final UTF-16 reads
status: done
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

On the last-unit consumer of clsx 2.1.1 at f14c61fd22, native takes
36.299 ms per million iterations versus V8 at 31.538 and Bun at 51.544.
The IR still joins the whole accumulator before the final code-unit read.

Recognize a private builder result used only for the final unit. Reuse
the existing append analysis and retain the last nonempty piece, while
checking the original cumulative size at each append. Preserve the empty
case, resets, conversions, side effects, errors and full-result calls.
Refuse other consumers, unknown representations and unsupported control flow.
Compare both backends with Node. Check the resulting IR, full texts, lengths
and partial reads, and compare the native loops with V8 and compiled Bun.

Keep the demand proof in final-unit.ts and reuse the existing flatten
choice and stringBuilder analysis. Extract append-size.ts so tail-version.ts
and length-version.ts share a single limit check. Integrate both projections
in the existing project-string-length.ts traversal, using one source index
and one use count per function. Require no new runtime ABI, no duplicated
bounds check generator and no helper emitted without a proven consumer.

## Implementation result

For a direct builder call, prove that all consumers of the returned text compute the guarded final UTF-16 unit. Account for both casts, the index, the two length reads, the bounds check and both flattening arms. Reuse the empty-prefix and append proof. Only produce a private version if the result has no other observer. Keep the existing charCodeAt computation so an empty result still yields NaN.

Keep the last nonempty piece and a separate cumulative length. Each append still evaluates its arguments and checks the original maximum before subsequent effects. Reset both on an empty assignment. Decline prefixes merged by a value-producing branch, exposed prefixes and unsupported calls. The original function is still available for consumers of the complete text.

### Refactor and review

Share the existing source index, use counts, builder analysis, call replacement, allocation retirement and overflow check between projections. Keep the final-unit proof separate from code generation. The independent static review found repeated use counting, duplicated call construction and duplicate boundary test setup. These now use shared helpers, and the overflow test also covers a reset after the first piece. No blocking correctness issue was identified.

### Verification

100 tests in five files passed with IR_VERIFY_ALLOC=1 and one worker. This includes 22 final-unit tests across WasmGC and Linear with a real RangeError at the boundary, unpaired surrogates, empty results, an empty append, getters, compact output and additional consumers. Type checking, Prettier, Biome, compiler boundary inventory, LOC and function budgets, coercion and oracle checks, and dead export checks passed.

### Measurements

Apple Silicon, 2026-12-29. Median warm milliseconds per million iterations after 1,000 warm-up calls. Four fresh processes per round with rotating order, two 20-round series with reversed starting order. Each program occupied each position ten times. Independent checks of warm and timed checksums. Untrained JS2 --native, stock Node 24.24.0 and Bun 1.5.0 build --compile. Process startup and build times are excluded.

| Driver | f14c61fd22 | This PR | V8 | Bun AOT | Wins vs prior / V8 / Bun |
|---|---:|---:|---:|---:|---:|
| clsx, last unit | 36.783 | 29.140 | 31.378 | 49.251 | 40 / 40 / 40 |
| clsx, last unit including low surrogate | 36.983 | 31.630 | 59.397 | 45.053 | 39 / 40 / 40 |
| clsx, all units | 40.059 | 39.868 | 42.969 | 49.727 | 20 / 38 / 39 |
| clsx, length with string | 24.117 | 24.341 | 47.436 | 38.792 | 18 / 40 / 40 |
| clsx, length with false | 18.977 | 19.020 | 18.627 | 22.011 | 22 / 12 / 40 |
| clsx, mixed length | 34.156 | 34.285 | 53.744 | 47.535 | 17 / 40 / 40 |
| Three keys | 22.474 | 22.752 | 51.584 | 41.969 | 17 / 40 / 40 |
| Five pieces | 13.186 | 13.026 | 36.759 | 25.936 | 28 / 40 / 40 |
| Two pieces | 11.702 | 11.819 | 25.686 | 25.629 | 23 / 34 / 40 |

The two last-unit drivers use clsx 2.1.1 with a string prefix and a fresh object. The first ends in a or b. The second alternates a digit, the end of tree and the low surrogate of an emoji. Native machine code grew by 356 and 328 bytes respectively. All seven control drivers had byte-identical machine code to f14c61fd22. Their timing variation is not evidence of an optimization. Background load varied.

For the original last-unit consumer the paired median improvement was 19.97% over the previous build, 6.62% over V8 and 41.17% over Bun. Each engine comparison won all 40 pairs, including each reversed half. With the varying Unicode suffix the paired improvement over the previous build was 15.26%. Both engines were slower in all 40 pairs there as well. V8 still led on the unchanged false-argument length control, with 28/40 wins. The comparison covers only these inputs and warm loops.
