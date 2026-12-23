---
id: 8087
title: "Wasmtime hot-runtime lane on the Prepared path, with a failed-row shape"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ci, benchmarks
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8054]
---

# Wasmtime hot runtime on the Prepared path

Split out of #8054 slice 2 (2026-12-16): `scripts/generate-wasmtime-hot-runtime.mjs` still compiles its five
programs with the ordinary pipeline (`compile(source, LANDING_WASMTIME_COMPILE_OPTIONS)`, `target: "wasi"`,
`optimize: 3`), and its rows say `compilerPath: "ordinary"` (validator: `assertOrdinaryRow` in
`scripts/benchmark-lifecycle.mjs`). Moving it needs more than a compile call:

- the generator, the validator (`validateWasmtimeRows`, paired cold/warm rows with positive timings) and the landing
  chart have no failed-row shape, so a refused program cannot be published as a refusal (#3904);
- the module-size rows (`wasm-host-wasmtime-module-size-per-test.json`, AOT / Javy / StarlingMonkey) switch with it;
- a local run needs `wasmtime` on PATH and the Rust cold host; the #8054 box had neither CLI.

## Measured (2026-12-16, branch `claude/8054-benchmarks-prepared-path-2` at `5a199bb708`, `compilePreparedBenchmark`, target `wasi`)

| Program | as published (with `export const benchmark = {…}`) | metadata stripped, cold | warm driver |
|---|---|---|---|
| fib-recursive | refused: top-level global storage needs a number … | compiles, 0 imports | abort: `performance` not in scope |
| array-sum | same | compiles, 0 imports | same |
| fib | same | compiles, 0 imports | same |
| string-hash | same | abort: mutable binding `text` (string) has no slot in `run` | same + `run` |
| object-ops | same | abort: ordinary read `.a` off its source carrier in `run` | same + `run` |

So the top-level refusal is the `benchmark` metadata object, which the warm variant already strips; stripping it for
the cold module too makes 3/5 compile. The warm lane needs a monotonic clock on Prepared `wasi` (the driver calls
`performance.now()`), or a driver that takes its timing from the host.

## Implementation Plan

- Compile both modules through `compilePreparedBenchmark` (`src/benchmarks/prepared-compile.ts`, target `wasi`,
  `optimizeLevel: 3`) from the metadata-stripped program; keep the Wasmtime-specific wasm-opt normalisation.
- Give a refused program a row per scenario with `status: "failed"`, `error` (the helper's `<stage>: <message>`) and
  no timings; teach `validateWasmtimeRows` that shape (paired names still required) and the landing chart a labelled
  "failed" bar, like `benchmarks/run.ts` rows.
- Rows say `compilerPath: "prepared-ir"`; drop `assertOrdinaryRow`.
- Warm lane: resolve the clock (a WASI `clock_time_get` capability on Prepared `wasi`, or host-side timing).
- Acceptance: the generator publishes five programs, compiled or failed with the refusal; no ordinary-pipeline row;
  the validator and `tests/issue-1764.test.ts` / `tests/benchmark-lifecycle.test.ts` cover the failed shape.
