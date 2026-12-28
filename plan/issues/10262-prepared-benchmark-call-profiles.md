---
id: 10262
title: Carry call profiles through the shared Prepared benchmark compiler
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: hard
task_type: performance
area: compiler, benchmarks
goal: performance
related: [7682, 8054]
---

## Implementation Plan

Use the compiler's existing profile options in the Prepared benchmark
entry point. Preserve the benchmark program and its target. Allow a
separate raw training compile for guarded methods and callbacks, then
replay those profiles alongside truthiness and Wasm branch profiles.
Keep the original unprofiled builds and published series available.

## Acceptance

- Exercise collection, application, an unseen call target, and requests
  for targets or optimizations that cannot preserve the training data.
- Compare unchanged Acorn 8.16.0 with and without profiles, training only
  on esbuild and Axios. Use the same compiler, optimizer settings, host
  and input protocol for each pair. The source to parse is supplied at
  runtime. Verify fresh modules against the reference compiler path.

## Reproduction

Run from the checkout with the dependencies in the lockfile. The first
command needs a new, empty destination name. The second runs the existing
website child with its usual warmup and sample counts.

```sh
mkdir -p .tmp
node --import tsx tests/dogfood/acorn-profiled-benchmark.mjs .tmp/acorn-comparison
for parser in tests/dogfood/.acorn/package/dist/acorn.mjs .tmp/acorn-comparison/{control,trained}.wasm
do
  node scripts/acorn-bench-child.mjs "$parser" tests/dogfood/.acorn/package/dist/acorn.mjs 100 11
done
```

The parser and its runtime input are separate. One instrumented compile
serves both collectors, using a fresh instance per training input.
The checked workloads cover 652 guarded method sites, 5 callback sites
and 194 truthiness sites on the measured checkout. The branch profile
comes from the specialized module built with names. Optimize those same
raw bytes for the final module without the training probes. The output
also includes the three options for a fresh compile.

The control matched the previous unprofiled benchmark byte for byte.
The profiled raw bytes matched the direct Prepared compiler with separate
training builds. Replaying all three profiles through a fresh benchmark
compile reproduced the optimized module byte for byte as well.

## Measurements

Local ARM64, Node 26.15.1, V8 14.6.202.34. Timed builds ran without
instrumentation. Each of six groups rotated two independent copies
of every build and V8, with 72 warmups per copy. Times are medians,
spread is the median absolute deviation, ratios are paired.

| Driver and build | Time ± MAD (ms) | Thread CPU (ms) | Time / V8 | Module bytes |
| --- | ---: | ---: | ---: | ---: |
| Acorn page, Stock V8 | 7.279 ± 0.170 | 7.118 | 1 | |
| Acorn page, control | 15.302 ± 0.437 | 15.001 | 2.117 | 1,159,675 |
| Acorn page, trained | 12.315 ± 0.237 | 11.925 | 1.680 | 1,303,477 |
| npm, Stock V8 | 6.931 ± 0.285 | 6.715 | 1 | |
| npm, control | 14.413 ± 0.208 | 14.087 | 2.106 | 1,113,015 |
| npm, trained | 10.303 ± 0.418 | 10.128 | 1.494 | 1,298,882 |

The dedicated Acorn page uses ES2025 and O3 with source transfer on each
parse. Training saved 20.85% paired wall and 21.86% thread CPU in six of
six groups. The two identical-copy comparisons differed by 0.63% and
0.83% in paired wall time. A separately counted parse executed 2,446,630
direct calls before and 681,278 after training. Indirect calls fell from
22,247 to 7,090. Total Wasm operations grew from 129,041,420 to 131,412,430.

The separate npm experiment used the ES2022 runtime driver with the
input already loaded and the same O4 budget for both builds. A local
adapter trained on that entry point and passed the branch profile to
the budgeted optimizer. Paired savings were 27.87% wall and 28.04%
thread CPU. Four additional alternating comparisons using the stock npm
sampling procedure gave 0.449 and 0.632 times V8 speed. No local
measurement replaces the published CI result.
