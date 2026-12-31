---
id: 9860
title: "Build fresh literal tables from direct call results"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
language_feature: object-literals
goal: npm-library-support
related: [9732, 9775]
---

# Build fresh literal tables from direct call results

On 611d14cef17fc, Redux creates a single-property action from a property
read. Even with the key known, a direct call producing the value breaks
literal table recognition. Hono also defines properties this way.

## Implementation Plan

Extend the fresh allocation path of src/backend/wasmgc/program/literal-tables.ts.
Reuse operandStart for stack boundaries and the existing descriptor check,
key identity, capacity, temporary storage and ordered materialization. Share
the matcher across both Prepared targets without a new pass or runtime API.
Require a closed direct call whose arguments cannot see the fresh owner.
Keep existing handling for visible class receivers and locally caught throws.

Verify generated tables and compare getter order, throws, overwrites,
inherited setters and receiver visibility with JavaScript on both targets.
Compare the same object and property access test262 inputs on both revisions.
Measure pinned Redux and Hono workloads at O4 including V8 and any working
direct controls. Separate module size from time.

## Results

On 2026-12-26 against 611d14cef17fc, the dynamic catalog drivers used
Redux 5.0.1 (create store, dispatch, read) and Hono 4.12.16 (create app,
register route, check path length) on Node 25.9.0. Prepared O4 with names
on both sides. Each pair used the same seed. Two series with byte-identical
artifacts, each with two processes in opposite orders, gave 128 measured
batches per row after warmup. Each batch checked the result against JS.
Redux ran 24,576 operations per batch, Hono 4,096 and direct Wasm 64.
Time reductions are medians of paired ratios. Times are separate medians.

| Package and target | Base ns | New ns | Less time | Wins | V8 ns | Direct ns | New bytes | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Redux WasmGC | 331.82 | 322.75 | 2.96% | 120 | 104.09 | trap | 692226 | +21 |
| Redux Linear | 298.03 | 292.46 | 2.06% | 104 | 102.94 | trap | 1024765 | +384 |
| Hono WasmGC | 1710.51 | 1724.03 | −0.15% | 63 | 253.30 | 4215.17 | 2126558 | −26 |
| Hono Linear | 1559.14 | 1505.68 | 2.66% | 120 | 236.86 | 4172.52 | 2579572 | +315 |

Hono WasmGC changed direction between series. No clear win there.
The old direct Redux driver dereferenced a null pointer on its first
operation. Instrumented copies separately counted dynamic data definitions
per operation dropping from 2 to 1 in Redux and 18 to 14 in Hono on both
targets. Both cookie 2.0.1 modules stayed byte-identical.

### Setup costs

Compiler and optimizer seconds are individual builds under varying load.
Module construction, instantiation including initialization and the first
operation are medians of 24 fresh Node processes with alternating order.
Empty calls in the warm runs measure the batch boundary in microseconds.
These costs are separate from steady-state throughput.

| Package and target | Compile s | O4 s | Module ms | Init ms | First ms | Empty µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Redux WasmGC | 8.94 | 2.44 | 1.970 | 2.379 | 1.362 | 1.292 |
| Redux Linear | 8.13 | 2.19 | 0.959 | 0.145 | 1.291 | 1.854 |
| Hono WasmGC | 22.96 | 7.19 | 4.723 | 4.470 | 4.320 | 1.375 |
| Hono Linear | 25.26 | 5.04 | 1.813 | 0.257 | 3.092 | 1.979 |

The new WAT assertion failed on the original single-key literal. All
13 tests in the four focused suites passed after the change. The caller
catches a throw from the second getter of the optimized pair. The case
with a local handler retains both original data definitions.
