---
id: 10308
title: "Read a short array literal at a dynamic index without allocating on a hit"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [8552, 8954, 10084, 10244]
---

## Problem

The runtime-dynamic color-name driver chooses a string with a numeric index
and then looks up the color in the package. Building and indexing a short
temporary array on each iteration accounts for a large part of that cost.

## Implementation Plan

Use the Prepared member lowering in src/ir/program. Reuse its operand counts,
index tests, array construction and property access. Separate the grouping of
member operations from the large legalization function. Keep one path for
ordinary reads including prototype getters, coercion and exceptions.

Only delay construction within one instruction list where one read accounts
for every use of a small literal. Keep the evaluation of all elements and the
key in source order. Test the optimized IR and compare both targets to Node,
including negative zero, misses, getters, exceptions and escaping arrays.
Measure the unchanged runtime-dynamic package driver against the base.

## Results

The existing operand scan in `dynamic-value-legalization.ts` flags functions
that read array literals. `memberBuffers` in `dynamic-member-runs.ts` groups
the reads between record initializers. A single use within 32 instructions
in the same list can compare the actual numeric key with up to four present
indices. The fallback runs the original construction and member read. Holes
and non-numbers always take it. Suspended functions keep their original code.

On Darwin arm64 and Node 24.24.0, use `buildNpmCompatPerfDriver` with the
unmodified color-name 2.1.1 package and standalone-dynamic lane, a numeric
wrapper of arity two and `compilePreparedBenchmark` at level 4 without LLVM.
Rotate JS, both targets at 4be05683a9 and both targets with this change.
Compare checksums on every call. Use 10 warmup rounds and 31 measured
rounds, alternating 2400 and 2401 iterations with a different seed each
round. Median foreground thread CPU time per iteration follows.

| Driver | Before | After | Binary size change |
| --- | ---: | ---: | ---: |
| V8 JS | 22.9 ns | same reference | n/a |
| WasmGC | 80.4 ns | 52.5 ns | +65 bytes |
| Linear | 76.7 ns | 51.7 ns | +69 bytes |

The saving here is in the driver's choice of input. The color table lookup
still executes on each iteration. This measurement says nothing about the
speed of dynamic property access on arbitrary objects.

For a separate numeric check, compare against 2bf859ec02 with the same
settings and 24000 or 24001 iterations. The source below took 22.75 → 2.46 ns
per iteration on WasmGC, 24.83 → 3.83 ns on linear and 2.21 ns in JS. This
case exercises dynamic elements with a bounded key. It is a microbenchmark.

```js
function choose(a, b, c, k) { return [a, b, c][k] }
export function run(n, seed) {
  let s = 0
  for (let i = 0; i < n; i++) {
    let x = (seed + i) | 0
    s += Number(choose(x, x + 1, x + 2, x & 1))
  }
  return s
}
```
