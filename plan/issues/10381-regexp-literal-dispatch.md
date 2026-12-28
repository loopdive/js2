---
id: 10381
title: Select a RegExp literal before allocating its matcher
status: done
completed: 2026-12-28
updated: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
goal: npm-library-support
related: [10315, 10355]
---

## Problem

The standalone Prepared IR path selects the matcher for a numbered
RegExp literal with a sequence of conditions. In a previous optimized
`glob-parent` build, the Wasm body contains 59 `br_if` instructions
whose operands already construct the matcher. Every failed comparison
can therefore allocate a discarded matcher and its capture names.

## Implementation Plan

Use the dense literal numbers in
`src/backend/wasmgc/resources/native-regexp-literals.ts` to dispatch
before evaluating a selected arm. Reuse `emitNativeRegExpCreation` and
the existing shared program, class, source and capture tables. Replace
the per-literal comparison with bounded groups of Wasm branch targets
so large packages do not produce unbounded block nesting. Keep the trap
for invalid literal numbers.

Check early, boundary and late literals, capture names, flags, independent
objects and lastIndex state against Node. Verify standalone and linear
execution. Count matcher allocations in a copy of the optimized module,
time uninstrumented builds of the original dynamic npm operation
alongside Node and report module size and startup separately.

## Result

In the optimized module on `b40d99c3a9da`, `__realm_regexp_create` built
the matcher as the value operand of `br_if`. Wasm evaluates that operand
even if the branch falls through. Select dense literal numbers with
`br_table` in groups of at most 64 blocks. A miss continues at the next
group with its first number subtracted. Only the chosen arm constructs
a fresh matcher. Existing source and table readers and the wrapper
are unchanged.

### Validation on 2026-12-28

- 49 tests passed across eight files. The structural test failed on the
  base. Both WasmGC and linear matched Node across 129 literals with
  named captures, varying flags and independent `lastIndex` state. The
  tests also cover linkage, duplicated literals, invalid selectors,
  dynamic compilation and assertion direction.
- A separate low-level probe exported the matcher and read its flags
  for tables of 0, 1, 2, 63, 64, 65, 127, 128, 129, 511 and 1,024 entries.
  All 2,114 valid selectors gave the expected flags and fresh objects.
  All 66 invalid selectors trapped.
- A counter before each of the 59 matcher `struct.new` sites in an
  instrumented copy of each O4 module counted 6,336 constructions on
  main versus 166 after dispatch, for 166 requests in 11 operations.
  Both checksums were 49. Exclusive CPU samples in the helper fell
  from 534/4,101 to 31/5,375. The measurements below used uninstrumented
  binaries with the same SHA-256 prefixes, `3e44c582a96b` on main and
  `623e5139a5a3` after dispatch.

### Standalone dynamic npm benchmark

Node 25.9.0, unchanged `glob-parent` 7.0.0, `globParent(pattern).length`,
Prepared IR, no imports, O4 with debug names. Each instance matched
84 Node checksum controls. The inputs are the three existing patterns
from the npm operation. This measures that operation only.

| Median per operation | Main | Dispatch | Node |
| --- | ---: | ---: | ---: |
| Warm wall time (µs) | 49.564 | 40.574 | 7.364 |
| Warm thread CPU (µs) | 37.875 | 31.019 | 5.379 |
| Allocated V8 heap bytes | 106,560 | 36,679 | 9,289 |
| Module bytes | 4,062,506 | 4,062,399 | — |

Eight processes alternated forward and reverse order with two instances
of each build and Node. Each discarded 120 warmup batches and measured
360 balanced batches of 66 operations per implementation, seed 4381,
checksum 286. The table shows medians after averaging the copies within
each batch. Relative savings use paired ratios, grouped into complete
ten-batch rotations. Dispatch was faster in 265 of 288 groups. Median
time saved was 19.98% (approximate 95% bootstrap interval 18.80–21.44%
within processes), and median thread CPU saved was 18.06%. Both pairs
of identical copies had intervals spanning zero. The median paired
speed relative to Node rose from 0.135× to 0.171×.

The separate allocation control subtracted V8's `total_allocated_bytes`
before each batch from the reading after it. Six warmup and twelve
measured batches of 1,320 operations per implementation alternated the
order, forcing GC before each batch. Allocated bytes fell 65.6%. This
does not measure retained memory or peak RSS.

### Build and startup

Single builds under variable concurrent load took 62.28 vs 67.19 s for
Prepared compilation, plus 33.76 vs 56.31 s for optimization. Both
received O4, without a lane deadline. Startup medians in milliseconds
come from six fresh processes per implementation rotating all orders.
Module time means Wasm compilation or Node package import. The rest
includes process startup, harness overhead and teardown. The initial
batch contains eleven operations. These timings vary with system load.

| Run | Setup | Read | Module | Instance | Explicit init | Initial batch | Rest |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 5.18 | 0.64 | 14.01 | 13.73 | 0.00 | 55.04 | 971.06 |
| Dispatch | 5.43 | 0.91 | 12.32 | 12.82 | 0.00 | 47.05 | 819.79 |
| Node | 4.34 | — | 5.12 | — | — | 1.41 | 45.74 |
