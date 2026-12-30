---
id: 10403
title: "Python runtime: support anonymous pipes between guest file descriptors"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10323, 10357, 10393, 10397]
depends_on: [10401]
---

## Problem

The official test_module_state_shared_in_global case in CPython 3.14.6
test_capi cannot exchange an object identity with a subinterpreter because
the WASI build has no os.pipe. Other original file and I/O tests require a
pipe too. Both targets use the same single-threaded guest.

## Implementation Plan

- Implement an anonymous FIFO in scripts/cpython-interpreter alongside
  the existing guest storage layer. Use a bounded queue and keep its two
  open ends in the same descriptor table as files. Do not involve host
  descriptors, paths, Python helpers or changes to the upstream tests.
- Integrate creation, sequential read/write, stat, flags, descriptor
  duplication and last-close handling in files.c and modes.c. Preserve
  nonseekability, short reads, nonblocking empty and full behavior, EOF,
  wrong-end errors and broken pipes. Reserve both descriptors atomically.
  State the limitation when a blocking operation cannot make progress in
  the single-threaded guest.
- Enable the real CPython os.pipe implementation in both fresh and cached
  builds in build.sh. Keep the WASI SDK and extension headers consistent.
  Enable the four vector I/O operations supported by guest storage,
  including handling all buffers in one pipe write. Verify WASI polling
  and signed descriptor checks in tests/issue-10403-python-guest-pipes.test.ts.
- Add focused end-to-end coverage. Verify object identity exchange with
  CPython's own test_capi on Wasm and native ARM64 and compare test IDs
  across all 47 previously measured modules. Check additional upstream
  I/O cases, including modules newly enabled by availability of os.pipe.
  Report new failures and omissions separately from successful tests.

## Result

Added a guest FIFO with 64 KiB of storage, 4 KiB atomic writes, poll
readiness and shared descriptor lifetime. CPython uses the same guest
operations as C and C++ extensions. A blocking call which needs the sole
thread to wake itself reports EDEADLK. The packaged library differs only
in the five sysconfig feature flags. The interpreter grew by 4,750 bytes.

All 92 project tests in 14 suites passed. In the 65 unmodified CPython
3.14.6 modules, both Wasm and native ARM64 retained all 10,432 prior
successes and added 30. test_capi gained three, including the exchange
between interpreters. test_posix completed with 51 passes after a negative
descriptor exposed an upper-bound-only check in the guest table. No
assertion failures or errors remain in this selection. 2,243 skip events
including subtests and nine whole-module skips keep both runners nonzero.
The interpreter still cannot start threads or subprocesses.
