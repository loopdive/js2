---
id: 10530
title: "Python runtime: link CPython extension libraries against shared WASI memory"
status: done
completed: 2026-12-29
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
related: [10120, 10438, 10458, 10471, 10481]
---

## Problem

The threaded reactor refuses extension libraries. Registering a module
as a builtin loses its file identity and any additional PyInit entry
points. The original CPython tests for datetime, imports and the C API
use ExtensionFileLoader to select different initializers from one file.
Clang can produce the original libraries with an imported shared memory,
but the linker rejects those limits.

## Implementation Plan

- Preserve shared wasm32 memory limits and retain the reactor's import
  when it re-exports its own memory. Resolve the libraries to that same
  memory. Keep mismatched memories and unsupported limits as errors.
- Preserve the data indices used by the SDK's initialization code.
  Do not repeat library initialization after a snapshot. Read the
  memory descriptor from the linked image before storing the heap.
- Exercise shared Wasm libraries with more than one Python initializer,
  fresh and restored instances, per-worker memory, private memory
  compatibility and negative cases. Check unchanged CPython tests with
  the corresponding WASI SDK build and compare their case IDs.

## Result

The Wasm reader and writer now preserve shared limits on memory. A
reactor that exports its own import retains that host binding and the
library uses the same slot. Passive data indices survive linking and the
snapshot reads the linked memory descriptor after import reordering.
Extension loading uses the same linker and CPython file registration in
both memory modes. Private memory mismatches remain link errors.

The original six extension sources built for wasm32-wasip1-threads load
as shared libraries. On Wasm and native ARM64 -O3, the upstream C API,
datetime, import and importlib suites gained 6, 1, 13 and 1 successful
cases respectively, with no lost successes. All four report incomplete
coverage due to upstream skips. The seven focused linker and extension
test files passed 59 checks, including a second snapshot and multiple
initializers. Type checking, lint, formatting and all seven gates passed.
The ordinary interpreter adds no table lookup during execution. Shared
metadata is resolved once at link and snapshot time.
