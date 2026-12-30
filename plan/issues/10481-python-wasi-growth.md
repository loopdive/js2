---
id: 10481
title: "Python runtime: observe memory growth across WASI workers before bulk operations"
status: done
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: python
goal: npm-library-support
related: [10453, 10458, 10463, 10471]
---

## Problem

The CPython 3.14.6 test_struct module starts five subinterpreters at
once. Wasm can trap while copying data allocated by another worker.
A two-worker program reproduces the failure without Python. One worker
grows the shared memory, writes the new page and publishes a flag. The
other observes that flag in an atomic loop. On Node 25.9.0 it can read
the new byte but still sees the old page count and traps in memory.copy.
Blocking in memory.atomic.wait32 can hide this difference. The native
runtime already publishes its memory size to all workers.

## Implementation Plan

- Preserve the original program for storage and native execution. Prepare
  growable shared wasm32 modules once before the worker group starts.
  Keep ordinary programs and fixed-size memories unchanged.
- Synchronize a worker's view on a size query and on bulk operations
  reaching a page outside the worker's view. Keep the actual operation
  and bounds check in WebAssembly. Reuse the linker's instruction reader
  and section encoder. No host memory copy or per-test exception.
- Cover source and destination ranges, exact page boundaries, empty
  ranges, overlap, fill, passive data, real bounds failures and a worker
  growing memory during a spin wait. Run the unmodified official tests
  and compare test IDs on both targets. Measure setup and execution cost.

## Result

The worker supervisor validates the original shared program before the
linker's instruction walk adds scratch locals. It prepares the module
once per suite. Private and fixed memories retain the original bytes.
The new page check keeps the actual copy, fill and initialization in
Wasm. The regression exercises both ends of a range, overlapping copies,
empty ranges, bad indices and genuine traps without a blocking host call.

On Node 25.9.0 the old worker trapped in test_struct in the full
CPython 3.14.6 run. The new one completed all nine independent repeats
with 42 successes and one upstream skip each. In the 492-module run with
the stream and runner fixes the same case IDs passed and the suite had
no worker errors or timeouts. The native ARM64 -O3 control reported those
same 42 successes. test_hmac retained 142 successes and three memory
skips. These are partial results for CPython, not a fully passing suite.

Ten alternating measurements after two warm-ups used the same saved
66,230,994-byte guest on both runners. Median time per invocation went
from 692.5 to 578 ms for test_hmac and from 505.5 to 452 ms for test_bool.
One-time preparation took 159 ms versus 17 ms before the fix. These
local timings include worker startup and are sensitive to other work.
The four targeted test files passed all 36 checks. Type checking, lint,
formatting and all seven project gates passed.

## Permanent regression coverage

The worker regressions live in
`tests/issue-10463-python-wasi-workers.test.ts`. Run them alongside
CPython's `test_struct` to cover both the memory operations and the
original worker trap.
