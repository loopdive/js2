---
id: 10453
title: "Python runtime: start WASI pthreads from CPython and its C libraries"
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
related: [10393, 10438, 10442, 10448]
---

## Problem

The guest in the Python PR series has no thread creation service.
In the 492-module run of CPython 3.14.6 with subinterpreters, 148 of
175 errors on each target involved thread creation. Issue 10448 makes
native worker state independent, but its test driver starts workers in
advance. There is still no implementation of the WASI SDK's
`wasi.thread-spawn` import for the guest to call.

On 2026-12-29 a separate build of the original interpreter and its
dependencies with WASI SDK 29 for wasm32-wasip1-threads and -pthread
produced a reactor importing shared memory, the usual clock and random
functions and that one additional function. With a local V8 host the
original Python threading module started and joined four threads.
Each reached a common barrier and retained its own threading.local
value. Native translation rejects the spawn import.

## Implementation Plan

- Validate the import and matching worker entry in the existing native
  module translator. Reuse its signature checks, entry generation,
  shared memory and worker-local instance state. Refuse incompatible
  modules before handing them to the linker.
- Implement the standard spawn operation in src/native/wasi-threads-c.ts.
  Start a fresh native thread with the SDK's argument and a distinct ID.
  Reuse the module initializer without reserving the parent's memory
  again. Serialize growth of shared memory and publish its size safely.
- Keep thread creation separate from the process-based JS worker API.
  Select the service in src/native/build-executable.ts only when needed.
  Keep the implementation and feature checks together. Verify that
  ordinary programs keep the same generated code and measure cost.
- Compare direct and nested thread creation in WebAssembly and native
  ARM64 at -O3, including argument delivery, memory growth, stack state
  and invalid contracts. Exercise Python threads with the actual
  interpreter. Report original CPython test results separately. Never
  change test.support or the guest's platform string to remove skips.

The production Python build also needs shared-memory snapshot and
extension loading support. Its currently shipped settings must keep
reporting their actual capabilities until that integration is ready.
