---
id: 10306
title: "Precompute bounded numeric calls and reuse guarded string searches"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [9426, 9585]
---

## Problem

The mixed workloads repeat expensive work even when the compiler can prove
that a numeric call has only two possible inputs or two searches agree.
Both Wasm targets trailed warmed V8 on these cases locally.

## Implementation Plan

Share callee eligibility and the existing evaluation budget with constant
folding. Only select precomputed results when both calls finish safely and
their inputs are distinguishable. Use the existing flat string traversal
and a shared text projection to reuse the first index under equivalent
string guards within one loop iteration. Keep argument effects and dynamic
method dispatch intact. Test both targets, including rejected rewrites.

## Results

[Measurements and reproduction](../../docs/benchmarks/turbofan-aot.md)
show a reduction from about 123 to 34 microseconds for Fibonacci on both
targets. Text search fell from 597 to 417 microseconds on WasmGC and from
478 to 304 on linear. WasmGC still trails JS on text search. Dynamic npm
calls remain a separate problem.
