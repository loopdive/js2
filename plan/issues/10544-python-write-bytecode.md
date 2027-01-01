---
id: 10544
title: "Python runtime: let CPython cache imports in writable guest directories"
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10156, 10401, 10529]
---

## Problem

The embedded interpreter always starts in CPython's no-bytecode mode.
The compiler can cache imports in its disposable instance. Applications
importing modules created later under /tmp cannot choose normal CPython
cache behavior at startup. The initial CPython 3.14.6 run reported 71
importlib skips for this reason alone.

## Implementation Plan

- Allow an explicit build setting in scripts/cpython-interpreter/build.sh.
  Pass the selected value to PyConfig.write_bytecode in program.c before
  initialization. Keep the existing default, the isolated filesystem and
  the ABI. Use CPython's own cache implementation in both cases.
- Verify rejection of invalid input before the build touches the output.
  Exercise cache creation, reuse, invalidation and read-only files using
  the packaged interpreter and a build with bytecode enabled. Keep the
  program startup flags and the observed cache behavior consistent.
- Compare unmodified CPython 3.14.6 modules on Wasm and native ARM64 -O3.
  Keep all skip decorators, the source inventory and verdicts intact.
  Report the two settings separately. Check the default binary for
  unwanted changes and measure the cost of the new setting.

## Result

Added JS2_PYTHON_WRITE_BYTECODE to the normal build. The default off
and opt-in settings reach PyConfig before initialization. Discovery
records the guest's own policy. Validation and aggregation now use one
list of result events. The loader, cache format and guest filesystem
permissions are unchanged.

- tests/issue-10544-python-write-bytecode.test.ts and
  tests/dogfood/cpython/bytecode.py cover invalid options, cache use
  and invalidation during a running application. The focused set passed
  25 tests in four files. The same guest program passed under both
  settings on ten alternating runs apiece.
- On the single-threaded build, CPython 3.14.6 import, importlib,
  py_compile and compileall passed 1,305 of 1,605 cases by default
  and 1,401 with writes enabled. Skipped events fell from 322 to
  226. The packaged permissions fix from issue 10401 removed two
  pre-existing read errors under both settings.
- With all nine C test modules, eleven unmodified CPython modules
  produced 1,821 passes and 215 skip events in 2,027 tests on both
  Wasm and native ARM64 -O3. All test IDs and verdicts matched.
  Compared with the same threaded guest without cache writes,
  import gained eleven successes and importlib gained 85. No
  previous success was lost. There were no failures or errors.
- The previous and default builds produced byte-identical single-threaded
  reactors and extensions. Opting in changed one byte of both the
  8,120,430-byte single-threaded reactor and the 11,067,903-byte threaded
  reactor. The sample program with writes grew from 24,674,216 to
  25,026,686 bytes. Median execution time was 122 ms by default and
  131 ms with writes, with overlapping 52–227 and 46–275 ms ranges
  under concurrent load. The default remains off.
