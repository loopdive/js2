---
id: 10171
title: "The Wasmtime benchmark compiles again, and measures linear memory"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ci, benchmarks, website
goal: performance
related: [8054, 8896, 10056, 10089]
---

# #10171: the Wasmtime benchmark compiles again, and measures linear memory

## Problem

- Every benchmark refresh on main stops at `refresh:benchmarks:wasmtime` with `own DATA field required: wholeProgram`
  (run 52124949889, 2026-12-27). The generator called the bundle's `compile` with the options of the old compiler, which
  #8896 removed. No figure of any benchmark is published while it stops.
- The Wasmtime section has no figures for linear memory. The website is to show that target first.

## Implementation Plan

- `scripts/generate-wasmtime-hot-runtime.mjs` compiles through `compilePreparedBenchmark`, as every other benchmark
  (the rest of slice 2 of #8054), once for WasmGC and once for linear memory. A row gets `linearUs` beside `wasmUs`.
- A linear memory module has no clock, so it cannot time itself. The host in `benchmarks/wasmtime-cold-host` gets
  `--warm`: every sample is one more call of the same instance. Both targets are measured that way. The self-timing
  program, the second compile per program and the second pass of wasm-opt go, and `landing-wasmtime-runtime.mjs` with
  them.
- Every run's result is compared with the one JavaScript returns (`expectedFixedOutputs`).
- `scripts/benchmark-lifecycle.mjs` requires the new lane and the Prepared path, and treats an older snapshot as one from
  before the switch.
- The website reads both lanes.

Quality: one table names the compiled lanes and one the module sizes; the generator gets shorter.

## Result

Local run on 2026-12-27, 4 cores, speed relative to JavaScript in V8 (cold / warm):

| Program       | WasmGC      | Linear memory |
| ------------- | ----------- | ------------- |
| fib           | 6.9 / 7.2   | 8.5 / 8.4     |
| fib-recursive | 60.2 / 3.4  | 61.1 / 3.5    |
| array-sum     | 30.0 / 22.1 | 38.8 / 22.9   |
| string-hash   | 1.24 / 0.62 | 0.77 / 0.80   |

`tests/issue-1173.test.ts` goes with the wasm-opt call it checked. `tests/wasm-opt-optimize.test.ts` checks the same flag
where wasm-opt is called now.

Tests: `tests/benchmark-lifecycle.test.ts`, `tests/benchmark-module-size-generator.test.ts`, `tests/issue-1764.test.ts`,
`tests/issue-10056-benchmark-targets.test.ts`.
