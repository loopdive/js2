---
id: 10293
title: Select wide records for repeated receiver initialization without a large prototype
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9448, 9685, 10244]
---

## Problem

The standalone WasmGC build of magic-string 1.5.3 spends 9,842 of 16,168
warm CPU samples in the general property writer on main 5bf1e38372d14e.
One constructor writes 16 different names. Its program has too few names to
qualify for large prototype layouts, and compact records only cover nine fields.

## Implementation Plan

Use the receiver and literal key evidence in compact-record-sites.ts for
both record sizes. Keep the existing compact choice first. Only consider
wide records in smaller programs with enough distinct writes to the same
receiver. The size prediction gives no proof of a property's attributes.
Reuse all guards, prototype checks and ordinary fallback paths in wide-records.ts.
Avoid repeating the table scan for each write or creating another layout.

## Verification

Run tests/issue-10293-wide-receiver-writes.test.ts and the existing wide-record suite.
Compare both unmodified npm lanes, input variation, checksums, timings and
module size against the same main revision. Keep setup outside the timed loop.

## Result

The WasmGC pass now reuses the compact constructor reader for the cost
decision in fused-property-read.ts. After compact selection declines,
16 distinct literal keys on one proven receiver justify the extra helpers
even below the program-wide threshold. That fills twice the initial
ordinary table capacity. Unknown receivers do not count toward this bound.
A method that executes only once can still trigger the module-wide cost.

On 2026-12-28, Node 25.9.0, main 5bf1e38372d14e and the change above,
both standalone O4 builds passed their original checksums. The dynamic
driver passed 3/3 API cases (2, 4, 6). Replaying the stripped modules in
one process with the native operation, all six execution orders three times,
gave these medians after eight warmup groups (150,000 operations per batch).
The candidate won all 18 pairs in both modes.

| Input | Main ns/op | Candidate ns/op | Node ns/op | Median paired speedup | Wasm bytes before / after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Runtime | 470.81 | 212.83 | 2.18 | 2.20× | 414675 / 429824 |
| Fixed | 441.69 | 188.95 | 0.76 | 2.34× | 414290 / 429471 |

Only the length of the result of append and toString is observed. These
numbers describe that operation on short inputs. They cannot establish
the speed of general source editing. The same candidate binaries (SHA-256
prefixes 94a8af3ddc4c and 540de51e3dd8) were emitted again after review.

For reproduction, run scripts/generate-npm-compat-report.mjs with node
--import tsx, --only magic-string --perf-only --no-write --inspect-binary
and an output path for each of --lane standalone-dynamic and --lane
standalone-static. Call __module_init once, then the benchmark export
with the batch count and, in dynamic mode, seed 4381 plus the group index.
Compare each batch against the operation in tests/dogfood/popular/operations.mjs.
Seven seeds and four additional batch sizes agreed in each mode.

Separate candidate CLI timings in ms (single builds under concurrent load).

| Input | Prepared compiler | wasm-opt | Wasm compilation | Instantiation | First batch |
| --- | ---: | ---: | ---: | ---: | ---: |
| Runtime | 4789.52 | 3072 | 11.48 | 1.72 | 1.70 |
| Fixed | 4355.11 | 2712 | 7.79 | 1.71 | 1.61 |

Four regression tests compare with Node across changed prototypes, field
initializers and two negative controls. The related suites for wide records,
shape reads and Intl passed. All seven runtime comparisons for fixed fields
passed. The fixed-field code inspection in issue-9685-fixed-record-fields.test.ts
line 101 found no fill helpers on both pristine main and the candidate.
