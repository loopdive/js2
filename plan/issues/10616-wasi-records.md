---
id: 10616
title: Keep private command exception readers out of record escape checks
status: in-review
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
sprint: Backlog
goal: performance
related: [10615, 7983, 8920]
assignee: "ttraenkler/codex-astra-wasi-records"
---

## Implementation Plan

Use the WASI wrapper's own export test in src/runtime/platform/wasi/command-module.ts.
Mark only private exception readers for a single-entry command in
src/compiler/prepared-lowering.ts. Let the compact record admission in
src/backend/wasmgc/program/compact-records.ts use that proof through
src/backend/wasmgc/program/closed-projection.ts. Preserve live exports
and the closed-field test for startup. Test mutations, throws and external
exports on both Wasm targets. Verify changes in the emitted code and
measure the unmodified npm Acorn workload on three shared-IR outputs
against a control, Node and Bun AOT. Require repeatable paired gains.

## Evidence and release condition

One predicate now identifies the exports the WASI wrapper keeps. The
existing field proof may discount private exception readers for retiring
compact records only. Startup still checks the complete interface. A
getter installed through an alias, deletion, a prototype change and an
uncaught error exercise both targets with and without a public function.

The npm Acorn 8.19.2 driver parses and counts the tree 20 times per call.
Two series of 12 paired rounds on Apple M5 Max used fresh processes,
a byte-identical control, Node 25.7.0 and Bun AOT 1.5.0. All 408 warm
answers matched. Each js2 build emitted all three targets together.

| Paired time vs previous build | Native | Linear | WasmGC |
| --- | ---: | ---: | ---: |
| On 5efe857222 | 1.0077 | 0.9870 | 0.9631 |
| With [method](https://github.com/loopdive/js2/pull/10342) and [prototype](https://github.com/loopdive/js2/pull/10343) checks | 0.9881 | 0.9851 | 0.9744 |
| Combined time vs Bun AOT | 1.2890 | 1.5263 | 2.3028 |

The integrated native command calls the materializer on layout retirement.
That function grew from 2316 to 2368 bytes on ARM64. The integrated
change won 16, 18 and 20 of 24 pairs respectively. The isolated native
change won only five. Keep this in review until both prerequisites land
and a fresh comparison confirms the combined result on main.
