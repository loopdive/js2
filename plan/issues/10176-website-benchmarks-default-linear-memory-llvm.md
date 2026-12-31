---
id: 10176
title: "The website's benchmarks show linear memory with LLVM first"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website, benchmarks, ci
goal: performance
related: [10056, 10089, 10171]
---

# #10176: the website's benchmarks show linear memory with LLVM first

## Problem

Linear memory is js2's primary target, and LLVM makes its release builds faster (project-lead decisions, 2026-12-27). The
benchmarks on the website still open with all targets side by side, and none is measured with LLVM.

## Implementation Plan

1. `website/components/benchmark-targets.js`: a page without `?target=` shows linear memory. "All" becomes
   `?target=all`; the other choices stay.
2. The linear memory lanes of the benchmarks are built with the LLVM option, through the one compile step
   `src/benchmarks/prepared-compile.ts`. Waits for the pull request with that option.
3. The benchmark refresh installs the LLVM version that the option needs.
4. The kernels section measures linear memory too, so that no section is empty by default.

This lands only when the published files hold linear memory in the Octane and Wasmtime sections (#10089, #10171). Before
that, both would open empty.

## Result

- `LINEAR_COMPILE` (`src/benchmarks/prepared-compile.ts`) is how every benchmark builds linear memory: micro benchmarks,
  Octane, Acorn, npm packages, Wasmtime programs and kernels. `optimizeBenchmark` is the one place that runs LLVM and
  wasm-opt; Octane now runs wasm-opt too. Programs that change a page keep js2's own code, because LLVM refuses their
  import.
- The two kernel chart generators were copies of each other. `scripts/lib/playground-kernel-chart.mjs` holds what they
  share.
- LLVM works out the sum of the `loop` kernel while compiling. The page says so instead of showing a speed.
- Runners on ubuntu-24.04 have clang 18, so no workflow changes.
- Measured on 2026-12-27 in a busy container, linear memory against V8, warm: richards 0.56 of V8's speed, raytrace 1.33,
  splay between 0.4 and 1.8 from run to run. Of the micro benchmarks, `mixed/text-search` is slower with LLVM (0.68 ms instead of 0.52 ms).

Tests: `tests/issue-10176-linear-benchmarks-llvm.test.ts`, `tests/issue-10056-benchmark-targets.test.ts`,
`tests/performance-page-benchmark-sources.test.ts`.

Quality: no second compile helper, no lane list outside the existing ones.
