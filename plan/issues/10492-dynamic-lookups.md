---
id: 10492
title: Share the hashed own-key test between ordinary objects and arrays
status: done
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

On 2026-12-29 at 1e99a0df8d, counting calls in the native LLVM input of
fast-deep-equal 3.1.3 gives two calls to the array own-key probe and two
calls to the general own-property query per comparison of objects with
two keys. Subtract counts for 1,000 comparisons from counts for 2,000
after the same warm-up. Check the same counts after the change.

Extend the existing computed hasOwnProperty probe in array-own-key-test.ts.
Use the plain receiver checks of plain-own-entries.ts and the table test of
ordinary-data-groups.ts. Remove the separate receiver conversion and
table masking. Keep one identity search and the existing runtime contract.
Do not answer for module bindings, uncertain collisions or exotic receivers
that need the general operation. Preserve key coercion order and proxy traps.
Verify with ordinary objects, null prototypes, inherited and deleted names,
accessors, arrays, proxies, and unrelated keys. Measure the emitted programs
on actual package and isolated membership calls against the previous build,
Bun and V8. Require fewer general queries and no duplicated table walk.

## Verification

IR_VERIFY_ALLOC=1. 38 tests passed in seven files, including nine new checks, existing #10462, #9695, #8414 and both #7710 files, plus four tests run from an unchanged local copy of issue-10303-own-key.test.ts. That file stays in the Bun branch. The new comparison cases run on WasmGC and Linear. A separate emitted WasmGC counter checks four probes and one general query. TypeScript 7, Prettier and Biome lint passed. No full Test262 run.

A separate instrumented LLVM build of fast-deep-equal 3.1.3, subtracting counts at 1,000 calls from 2,000 with matched warm-up, shows two table probes per comparison throughout. General own queries fell from two to zero, findOwn from nine to seven and strict equality from 19.5 to 9.5. General property reads remain at 13.

## Measurement

Apple Silicon, 2026-12-29. Native JS2 without training against Node 24.24.0 and Bun 1.5.0 build --compile. The baseline is 1e99a0df8d. The subsequent update to 3628763d0d changed only npm benchmark results. Same driver and input on each engine. Medians in milliseconds for one million calls or 200,000 for fast-deep-equal. Two reversed series, rotated positions, 32 fresh processes per engine per row. Each process warms up for 1,000 calls. Independently checked warm and timed answers. Build and startup excluded. Percentages use median paired ratios.

| Program | Previous | JS2 | V8 | Bun | Paired change | Wins vs previous | vs V8 | vs Bun |
|---|---:|---:|---:|---:|---:|---:|---:|
| Two present names | 26.812 | 11.849 | 4.183 | 2.010 | -55.55% | 32/32 | 0/32 | 0/32 |
| Present and absent | 29.550 | 12.244 | 4.369 | 1.969 | -58.44% | 32/32 | 0/32 | 0/32 |
| Array control | 11.867 | 11.931 | 4.247 | 4.027 | +0.41% | 8/32 | 0/32 | 0/32 |
| fast-deep-equal existing objects | 62.105 | 54.297 | 9.037 | 6.607 | -12.35% | 32/32 | 0/32 | 0/32 |
| fast-deep-equal fresh object and array | 63.368 | 59.569 | 9.380 | 7.578 | -5.96% | 32/32 | 0/32 | 0/32 |

The two object probes and both fast-deep-equal drivers improved in every pair. The existing array control took 0.41% longer in the median paired comparison and won only 8 of 32 pairs. Both external engines still won every pair. The thirteen general reads per comparison remain a separate cost.
