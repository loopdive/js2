---
id: 10176
title: "The website's benchmarks show linear memory with LLVM first"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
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

Quality: no second compile helper, no lane list outside the existing ones.
