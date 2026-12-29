---
id: 10438
title: "Python runtime: build CPython's subinterpreters and cross-interpreter queues and channels"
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
related: [10103, 10323, 10393, 10403]
depends_on: [10417]
---

## Problem

The CPython 3.14.6 WASI build omits _interpreters, _interpqueues and
_interpchannels. The guest already creates interpreters via the C API.
The Python standard library cannot use them. On the preceding Wasm and
ARM64 builds the official test__interpreters, test__interpchannels and
test_crossinterp modules skip on import. test_interpreters runs five
skipped cases and no successful cases.

## Implementation Plan

- Compile the three original C modules in scripts/cpython-interpreter/build.sh
  against the same headers and runtime as the other builtins. Keep the
  standard library sources, official tests and selection unchanged.
- Replace the duplicate declarations and registration rows in program.c
  with one list. Keep the guest's thread capabilities accurate. Running
  several interpreters sequentially does not require worker threads.
- Check independent execution state, exception propagation, communication
  and destruction using the packaged interpreter. Check previously passing
  cases and compare the affected official modules on Wasm and native
  ARM64 with -O3, including the C test extensions. Investigate any loss of
  a previous pass, traps or timeouts. Record new capability limits.
- Verify that rebuilding reproduces the shipped interpreter, that existing
  imports and exports remain available and that the packaged library only
  changes if the target configuration requires it.
