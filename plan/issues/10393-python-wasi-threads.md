---
id: 10393
title: "Python runtime: expose the WASI guest's actual thread capabilities"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: python
goal: npm-library-support
related: [10148, 10323, 10334, 10364]
depends_on: [10384]
---

## Problem

The guest can link pthread_create but system.c always returns ENOSYS.
CPython 3.14.6 configures the WASI SDK 29 build as a fully functional
pthread target. Python reports pthread in sys.thread_info and Python.h
advertises Py_CAN_START_THREADS. The official test_sys rejects the name.
The original test_capi aborts on both targets. The last method started in
the Wasm trace was test_critical_sections_gc. It starts three threads and
waits for them without checking the return values.

## Implementation Plan

- Keep the SDK implementation of pthreads, including its thread-local
  storage. Give the guest a build setting for the unavailable thread
  creation facility. Use the same capability in the CPython header and
  its runtime description as CPython uses for single-threaded Emscripten.
- Apply the change to the work folder on fresh and cached builds. Require
  the correct header when compiling program.c. Test the production guest
  and an extension that creates and deletes thread-local keys.
- Use unmodified CPython tests and the normal driver on Wasm and native
  ARM64. Account separately for the three thread-dependent methods that
  upstream does not compile for single-threaded guests. Preserve every
  earlier success reported by the focused runtime and C API runs.

## Result

The guest now reports pthread-stubs and leaves Py_CAN_START_THREADS
undefined for clients of Python.h. It keeps SDK 29's pthread headers,
locks and thread-local keys. Using CPython's internal implementation
of HAVE_PTHREAD_STUBS instead broke C++ clients of Python.h. Its
pthread_key_create would also abort on non-null destructor functions.

The WASI build still has one thread. CPython's own conditional in
Modules/_testinternalcapi/test_critical_sections.c no longer includes
test_critical_sections_gc, test_critical_sections_threads or
test_critical_sections_stw. These three tests are uncovered. None is
counted as a pass or as a skip. The runner is unchanged.

Both targets returned reports for the full test_capi package in
the focused run. Of 1,120 cases, 923 passed and 191 were skipped.
One error needs os.pipe. Five need alternate entry points in
_testmultiphase. All 705 successes from the previous isolated runs
of its submodules are included. test_sys now passes test_thread_info,
bringing its total from 52 to 53.

The same 7,712 tests passed on Wasm and native ARM64 in a selection
of 46 official CPython 3.14.6 modules. Of 9,345 started cases there
were six errors, zero failures and 1,645 skip events including subtests.
The runner exited 1. Four modules passed in full, 36 remain incomplete,
five skipped at import and one returned errors. All 6,655 successes
from the ctypes selection remain. The test module list is the 35 from
#10384 plus test_sys, test_capi, test_sysconfig, test_context, test_thread,
test_threading, test_threading_local, test_threadsignals, test_free_threading,
test_thread_local_bytecode and test_threadedtempfile. Each target used
--timeout-ms 900000 with the five freshly compiled C test extensions.

All 74 focused project tests in 12 files passed. The regression in
`tests/issue-10103-python-interpreter.test.ts` checks the reported
thread name and preserves thread-local state across a failed start.
It failed on the previous build at the reported thread name. A C extension
created, set, read and deleted keys with a destructor twice and received
ENOSYS from pthread_create. It compiled against the same headers as C++.
The native and Wasm programs agreed. The Wasm probe also confirmed the
addresses of all 3,007 C API symbols.
The shipped interpreter remains 8,116,578 bytes. The library is unchanged.
The build used the previous ../src path and SOURCE_DATE_EPOCH=1798384022
for the CPython archive. The test interpreter grew by 16 bytes.
