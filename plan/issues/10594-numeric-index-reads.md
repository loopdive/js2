---
id: 10594
title: Probe dense arrays on computed Number reads
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A native call count on the recursive equality driver with direct self
calls showed 11.5 TypedArray probes and 8.5 general index reads per
comparison. The input objects contain ordinary arrays. Check the same
driver against main and measure the untrained native executables.

- Use the existing dense probe on reads with a Number-only computed key
  when the program contains arrays. Share the numeric index with the
  TypedArray fallback. Leave explicit receivers and writes alone.
- Reuse the loop pair's probe and preserve both observable fallback reads.
- Compare Node output on holes, getters, proxies, null, exotic indices and
  forced misses. Check emitted calls and time both dense and typed inputs.

In dynamic-typed-element-sites.ts share one numberOrNaN conversion between
probeRead and the existing typed read. In loop-read-pairs.ts keep one
fallback builder for both reads. Verify a single dense call with two
consumers in the existing repeated-read IR test and count the individual
hits and misses of the compact-record fixture.

## Verification

The dynamic key in the paired loop loads a slot. Its miss still does a
separate computed Get at each site. A getter can change the second
answer. The shared-probe tests cover this and the forced fallback on
both backends. The constant-index fixture selects its row with a string
so it measures only the following index. Nine reads of Object.keys names
move to dense hits in the compact record fixture.

The unoptimized native diagnostic on fast-deep-equal 3.1.3 with reused
objects goes from 11.5 to 3 typed reads and from 8.5 to zero general
index reads per call. The optimized driver saves 6.6% in 32 rotating
pairs against a15157fce0. With 2 million indexed reads of four elements,
the paired median drops by 27.7% for arrays, 28.1% for alternating
arrays and Uint8Array, and 1.8% for Uint8Array alone. Node 24.24.0 and
compiled Bun 1.5.0 are faster on these inputs.
