---
id: 10953
title: "Python AOT: compile CPython's _stat extension for WASI file modes"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10914, 10945, 10950]
---

## Problem

The standard stat module imports _stat when present. Without the extension
the C class of CPython 3.14.6 test_stat skips all eleven tests. The Python
version alone cannot reproduce unsigned mode conversion or WASI C constants.

## Implementation Plan

Compile the pinned Modules/_stat.c method table, file type and permission
operations and module constants with WASI SDK 29. Use the existing staged
index protocol, keep sys.modules blocking and preserve the original stat.py.
Compare both test classes, including skip reasons, with the original guest.

## Implementation and verification

The import-free Wasm kernel uses the guest's sys/stat.h and stat_exec.
Python values and exceptions stay in the evaluator. A mode that is known
only at run time still requires dynamic lowering. Exercise fresh modules,
the 32-bit boundary, index overrides, all sixteen file type fields and
the difference between blocked and available _stat.

On the combined Python tree, unmodified test.test_stat ran 22 cases on
linear, WasmGC and native ARM64 -O3. All 16 success IDs and six platform
skips matched the guest. The latter cover Windows constants, macOS flags
and UNIX sockets in each class. The strict no-skips gate remains unchanged.
