---
id: 10463
title: "Python runtime: run CPython tests in a shared WASI worker group"
status: in-progress
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10323, 10453, 10458]
---

## Problem

The CPython 3.14.6 snapshot from issue 10458 ran 623 tests on each
target with an experimental host. On 2026-12-29 the same program in
the regular wasmRunner failed before test.test__interpchannels with
`Import #4 "wasi": module is not an object or function`. A parent that
waits inside Python cannot service the event loop to start another
thread or handle a worker trap. The existing per-module timeout only
owns one worker.

## Implementation Plan

- Keep the normal CPython entry, output, timeout and test accounting.
  Let scripts/check-cpython.mjs accept a prelinked interpreter as an
  explicit alternative to the dynamic C test directory. Identify the
  selected artifact in the report. Keep source and inventory checks.
- Share the program's WebAssembly.Module and a fresh shared memory
  across the workers of one invocation. Read limits using the existing
  interpreterMemory helper. Keep the parent and all WASI workers under
  one supervisor outside the guest. Route nested spawn requests to it
  with a synchronous reply. Use the existing Python runtime services.
- Reuse the same lifetime and error handling for one or many workers
  in tests/dogfood/cpython. Propagate child failures even when the
  parent is waiting. Terminate the whole group after success, timeout
  or a trap. Keep ordinary programs isolated.
- Cover independent and nested launches, arguments and IDs, shared
  memory, timeout and failure paths. Run unmodified CPython tests,
  compare the outcome IDs on Wasm and native ARM64 -O3, and measure
  the existing private-memory runner. No changes to test.support,
  platform detection, suite discovery or pass criteria.
