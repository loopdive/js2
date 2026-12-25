---
id: 9477
title: "A quick build leaves out the passes over the finished module and the start ahead of time"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: ir, backend
goal: test262-conformance
sprint: current
parent: 8538
related: [9027, 9354, 9465]
---

# A quick build without the passes over the module

## Problem

`prefer: "quick-build"` ([9354](9354-quick-build-preference.md)) left out the passes over the IR and Binaryen. The passes
over the finished module still ran (about 200 of 860 ms for a typical test262 test, main `488f8d0f6`), and so did the
start ahead of time ([9024](9024-linear-startup-at-compile-time.md)), which emits, compiles and runs the module once inside the
compiler. A library is built without these passes, so nothing needs them.

## Implementation Plan

- `src/compiler/prepared-lowering.ts`: `optimizeProgram` holds the passes, cut out of `lowerPreparedProgram`. A build
  whose limits say `optimizes: false` calls neither it, nor `shareLocals`, nor the start ahead of time. What a WASI
  command and host services need runs behind it in every build.
- No new switch: `BuildLimits.optimizes` already says it.

Acceptance: other builds keep their bytes, and a quick build computes the same.

## Result (2026-12-25, 4-core cloud container, Node 25.9)

237 test262 files without Temporal, compiled and run both ways: same exit code and output for all. Time for all, three
at once: 824 s without, 505 s with the setting (39 % less).

Nine small compute programs, median of each column. Compile times are single compiles in a warm process.

| Build | Compile ms | Run ms | Bytes |
| --- | ---: | ---: | ---: |
| `quick-build` | 367 | 526 | 81,185 |
| default | 687 | 406 | 80,025 |
| `fast`, `-O3` | 2,381 | 347 | 56,657 |
| `compact` | 2,243 | 356 | 52,435 |

A quick build's code is 1 to 5.6 times as slow as the default's. It pays off up to about half a second of run time.
