---
id: 10384
title: "Python runtime: resolve the embedded C API through ctypes"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10153, 10323, 10334]
depends_on: [10377]
---

## Problem

The interpreter exports CPython's C API for extensions but its dlsym
rejects every name. On the compression branch at 844d972f the official
test_stable_abi_ctypes reports 905 subtest errors and test_ctypes another
six errors on both targets. The former names already exist as 764
functions and 141 globals in the guest.

## Implementation Plan

- Derive a sorted symbol table from the same libpython symbols used for
  exports. Resolve the real guest addresses in foreign-calls.c without
  opening host libraries or exposing the host environment.
- Use the existing libffi types to marshal calls in the WASI guest.
  Keep callbacks working and cover the variable arguments passed after
  the declared parameters. Keep lookup separate from call marshalling.
- Use the original test_ctypes and test_stable_abi_ctypes unmodified on
  both targets. Verify data, function calls, errors, callbacks and
  unknown names on production programs. Check the original runtime
  selection for lost successes and measure the binary size change.
- Include the other users of ctypes.pythonapi. With symbol lookup
  enabled, test_code reached a C-to-Python destructor call for the first
  time. Provide real table entries for retained guest destructors while
  preserving pointer casts and direct Python calls.

## Result

The archive provides 2,695 functions and 312 data symbols. The guest
resolves all 3,007 names to their actual function table indices or data
addresses. The production probes checked every one against the Wasm
exports and compared the full output with native ARM64.

The build emits checked indirect calls for all 54 Wasm signatures in
libpython. It reads Clang's declarations to find variadic functions
and distinguish callbacks from ordinary pointers. A temporary copy of
CPython's callproc.c sets FUNCFLAG_PYTHONAPI for guest calls so errors
reach CDLL(None) before result conversion. The original source files
and unit tests are unchanged by this adaptation.

There are 16 slots for retained void(pointer) callbacks from guest C.
Passing structures by value, arbitrary callback signatures from C and
opening host libraries remain unsupported. The interpreter grows by
93,418 bytes. Its Python library is unchanged.

All 73 project tests in 12 focused files passed. On each target the 35
official test modules ran 8,023 tests, with 6,655 passes and no errors
or failures. The 1,386 skip events include subtests. The runner reports
four passing modules, 31 incomplete modules and exit status 1.

Compared by test name against the 27-module compression run and the
eight other reports from the 492-module run on the same base, there
are 46 additional passes per target and no lost passes. Of those, 37
are in test_code, six in test_ctypes and one each in test_bytes,
test_frame and test_stable_abi_ctypes. The 905 missing-symbol subtests
of the last module belong to one test method.

The separate test_capi run still stops in test_misc. A diagnostic
Wasm run reached test_critical_sections_gc, which starts three threads
and waits for completion. Running the package's modules separately
also exposed the four PySys output tests in test_sys. They use the
ctypes default c_int for a void result. After a signature rejection,
the guest can now call the matching void function with exactly the
same argument types. It clears the result slot for the requested
signed 32-bit type. The test_sys module passes all seven cases.
