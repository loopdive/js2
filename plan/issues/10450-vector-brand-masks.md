---
id: 10450
title: Project array tests over fixed literal tables
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

A dynamic numeric lookup in a fixed heterogeneous table loads the whole
element just to ask whether it is an array. The compiler knows the
unchanging literal behind each of these reads.

## Implementation Plan

Use the existing askedForArray and provenArrays results in src/ir/classes/sealed-facts.ts.
Factor the call analysis and lowering out of proven-array-sites.ts into
a dedicated array-test module. Share one decision per call across the
existing direct test and a bit test for a single fixed literal with at
most 32 known entries. Reuse indexBelow for exact numeric keys and
out-of-range reads. Preserve receiver, literal and index evaluation.

Check WasmGC and linear against Node, including writes, proxies, holes,
invalid indices and evaluation order. Require IR evidence of load removal,
compare long native loops against the parent, Node and Bun AOT and check
unrelated code. Keep one builtin proof and one bounds implementation,
with no size exceptions or backend-specific changes.

## Verification

The shared call check in array-uses.ts now requires the existing
outside.leaves proof. The array-test module reuses isPrimitiveValue
from descriptor-literal.ts, including its import-aware check for
undefined. The 27 new tests and 109 neighboring tests passed with
allocation verification. A separate static review checked both guards.

On Apple Silicon, 25 rotating rounds of 10,000,003 reads per process
on ebd63c0e7a took a median 2.499 ns per read before and 0.060 ns
after for eight alternating values. For 16 values in permuted order
the medians were 2.754 and 0.341 ns. The first loop compiled to
vector shifts and sums. Both were faster than Node 24.24.0 and Bun
1.5.0 in all rounds. Native code for the two clsx controls was byte
identical. The controls allocate fresh arrays and still trail both
engines. These results exclude startup and compilation.
