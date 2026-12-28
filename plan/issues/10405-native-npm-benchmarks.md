---
id: 10405
title: "Measure npm package workloads as native executables"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: benchmarks
goal: performance
related: [10056, 10227]
assignee: ttraenkler/codex
---

# Native npm benchmarks

The published npm speed data at `2a1a1782fe` has 57 dynamic WasmGC
measurements, one linear memory measurement and no native executables.
Node.js supplies the JavaScript comparison for each workload.

## Implementation Plan

- Use the dynamic package drivers and the native benchmark builder to
  run the same operations with inputs supplied to the executable at run time.
  Check their results against Node.js before accepting any speed.
- Keep time limits and per-package errors separate from existing WebAssembly
  measurements. Carry native results through the refresh and publication steps.
- Display cold and warm speeds under Native in the npm section. Verify the
  target filter, a real executable, the result checks and publication data.

## Verification

The local `--perf-only --lane native-dynamic` runs for Acorn, clsx and ms
produced real executables and matched Node's first result (422, 14 and
250 respectively). The ms driver also matched all three individual inputs.
Each run measured nine warm batches and nine fresh starts. The full clsx
worker produced the static and dynamic WasmGC rows and the native row in
one partial report. These local runs check correctness. CI owns the
published timings.

The permanent regression tests in `tests/issue-3781-npm-perf-lanes.test.ts`
cover native execution and result validation. The target filter is covered
in `tests/issue-10056-benchmark-targets.test.ts`.

All 98 tests across 12 focused suites passed. In Chrome, the three
combined partials showed three native rows and one dynamic WasmGC row.
The cold and warm ratios matched the underlying timings. A failed
checksum generates no speed or history point.
