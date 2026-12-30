---
id: 10576
title: "Measure all three npm targets from one Prepared IR and default js2 to native"
status: in-progress
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: benchmarks
goal: performance
related: [10405, 9668]
assignee: ttraenkler/codex
---

# Shared builds for npm measurements

Prepare a dynamic workload once. Emit WasmGC and linear memory together and
compile the measured linear module into the native executable. Measure each
against Node and keep missing or failed results visible. Separate compiler
timings require independent builds. Static workloads use different inputs.
Keep the internal benchmarking policy separate from the user's default CLI output.

## Implementation and checks on 2026-12-30

- The npm report prepares the dynamic driver once. It optimizes the two emitted
  modules separately and hands the optimized linear bytes to the executable
  builder. Joint builds report shared preparation time and any linear-only
  passes omitted by the common path. Only an isolated build may supply a
  per-target compiler timing. Binary diagnostics still accept one module.
- Cards show Native, WasmGC and Linear together. An absent measurement stays
  absent until that package runs again. The old reports remain unchanged.
- Both npm packages now select native output for plain `js2 input.js`.
  Use `js2wasm` or `js2 --standalone` for the previous module output.
  The library API retains its default. Native builds require clang 15 or newer.
- Verified with the npm report, CLI and website tests. The React element
  driver returned 54 on all three targets in a bounded run on Node 25.7.
  The executable consumed the same 4,538,996-byte module that ran in Node.
  This check exercises element creation and cloning, not server rendering.
- Separate local comparison against the [runtimes.js.org npm workloads](https://github.com/js-runtimes/js-runtimes.github.io/tree/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench)
  uses their own bundles and checks both result lines against Node and Bun AOT.
  Acorn 8.19.2 includes AST traversal there. The site driver continues to load
  the unchanged 8.16.0 module source after instantiation.
