---
id: 9726
title: "Verify every timed npm batch against native Node"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: ci
goal: performance
related: [3781, 4666, 8054]
---

# Verify every timed npm batch against native Node

The npm report at 2daf7ee29947 has runtime timings for eight of its 24 packages.
The generator compares one call before timing. A bug at index one or later
can therefore produce a speed ratio even when the measured batch is wrong.

## Implementation Plan

- In scripts/lib/npm-compat-perf.mjs capture both batch returns in measureStandalonePerf.
  Check finite numeric checksums after both clocks stop, preserving alternating order,
  iteration counts and the median of paired ratios.
- In scripts/generate-npm-compat-report.mjs have measurePreparedLane report
  result-mismatch with the failing phase, pair, count and checksums. Skip cold
  timing and chart output for failed comparisons.
- Check a mismatch after a successful probe, both orders, a warmup failure,
  equal nonfinite values, signed zero, and correct pairs. Verify on real pinned npm drivers.

## Result

Each warmup and timed pair now compares the actual finite batch returns after timing.
A mismatch discards all ratios and identifies the failing round. The existing
one-call check uses the same predicate. No extra invocation enters the measurement.
The performance test that observes order now returns a valid checksum. The
optimizer receipt test follows the current explicit target with its standalone default.

Seven focused suites passed all 39 tests. The 12-call control fails as intended
when the driver returns the result of index zero alone. The real uuid 14.0.1
dynamic WasmGC driver completed two warmup and nine timed pairs of 2,503,419
calls with matching checksums on Node 25.9.0. Its seed selects a constant UUID
throughout each batch. This check can reject differing totals but cannot detect
two wrong results that cancel each other or establish whole-package correctness.
