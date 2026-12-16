---
id: 8054
title: "Switch the CI benchmark harnesses to the Prepared IR path, series continued"
status: blocked
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ci, benchmarks
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8049, 8050, 8051, 8052]
---

# The harness switch

Blocked until #8049–#8052 land, so the switch does not publish mostly failed rows (measurements in #8046).

## Implementation Plan (draft)

**One compile helper.** A shared module compiles a benchmark program on the Prepared path. It is used by every
harness below, so none of them repeats the options:

- `compile` / `compileMulti` from `src/test262/test262-prepared-entry.ts` with
  `wholeProgram: { kind: "prepared-program-required", version: 1 }`.
- The Prepared path refuses `optimize` and `runtimeEvalProvider: false`. The helper therefore runs wasm-opt on the
  emitted binary itself (`optimizeBinaryAsync`, `src/optimize.ts`) and leaves the eval provider at its default.
  It checks that the module still has zero imports.

**The benchmark program shape.** The ECMAScript workload stays JS. A typed TS entry presents it, because JSDoc
types nothing on the native lane (#7667), and only a primitive signature is a callable export:

```ts
import { run as body } from "./bench.mjs";
export function run(): number {
  return Number(body());
}
```

**Harnesses** (series names unchanged):

- `scripts/generate-npm-compat-report.mjs`:
  - The `standalone` and `standalone-dynamic` perf lanes (`compileStandaloneLane`, `compileNpmCompatPerfLane`)
    compile on the Prepared path.
  - The JS-host perf lane is no longer measured in CI.
  - The record gains `compilerPath: "prepared-ir"`, so a reader can tell where the series switched.
- `benchmarks/harness.ts` / `benchmarks/run.ts`:
  - `gc-native` continues on Prepared standalone (WasmGC), `linear-memory` on Prepared linear.
  - `host-call` ends (JS host sunset).
  - The suite sources are type-stripped to JS behind the entry above.
- `scripts/generate-playground-benchmark-sidebar(-no-jit).mjs`, `scripts/generate-size-benchmarks.ts`,
  `scripts/generate-browser-runtime-benchmarks.mjs`, `scripts/generate-wasmtime-hot-runtime.mjs`: the same helper.
- DOM entries are skipped with an explicit `paused: #8053` row until #8053 lands. They are not silently dropped.
- Workflows (`npm-compat-refresh.yml`, `benchmark-refresh.yml`): only the lane selection changes. Expect a longer
  compile: Acorn takes about 166 s locally on the Prepared path.

Acceptance:

- Every published row names its compiler path.
- No row is produced by the ordinary pipeline.
- Rows that fail on the Prepared path are recorded as failed with the refusal, as #3904 requires.
- A local run of each generator, and a dry run of both workflows.
