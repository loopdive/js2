---
id: 10571
title: "Python runtime: call linked C libraries and their callbacks through ctypes"
status: done
completed: 2027-01-01
created: 2026-12-30
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10384, 10397]
depends_on: [10471]
---

## Problem

The Python loader keeps only module initializers. CPython's original
_ctypes_test library also exports public C functions and data. Six
ctypes test modules trap when a C callback receives a heap address in
place of a function table index.

## Implementation plan

Preserve the checks on Python initializers. Register public C code and
relocated object addresses against the linked file. Derive callback
parameters from C declarations, check the Wasm ABI before crossing into C,
and keep closure slots alive until libffi releases them. Preserve ordinary
void pointers and reject unsupported callback shapes before invocation.

Build the original _ctypes_test module with the WASI SDK. Compare full
test_ctypes reports and individual submodules on the actual interpreter.
Check Wasm, native ARM64 and the existing Python extension tests.
Keep upstream tests and platform conditions intact.

## Implementation and checks

Resolve public functions and data against the library inode. Reuse the
existing placement and snapshot path. The compiler records callback
positions from Clang in the extension and libffi checks the declared
signature before handing C a stable table index. A by-value struct gets a
private copy. Large results use an indirect address. Bounds on recursive
parameter conversions also protect the separate Wasm call stack.

The single-threaded and threaded builds of _ctypes_test each reproduced
byte-for-byte. The production library archive did not change. The guest
grew by 19,422 bytes on this branch. All 33 focused project tests passed.

The Wasm selection covered twelve CPython modules with 3,371 successes,
472 skip events, two expected failures and no errors or failures.
test_ctypes increased from 255 to 550 successes without losing any
earlier success. 72 skip events remain in that module. The separate
single-threaded test_capi run retained the earlier four thread errors.

The C callback builder handles one translation unit. The runtime has
16 live callback slots and a finite set of typed invokers. Unannotated
library pointer arguments remain opaque. These are embedded CPython
measurements and do not establish direct Python AOT coverage.

The fixtures in tests/issue-10120-python-extensions.test.ts exercise
two relocated libraries, callback declarations, invalid signatures and
opaque data pointers. tests/issue-10384-python-ctypes.test.ts checks
callback lifetime, conversion errors and C API behavior.
