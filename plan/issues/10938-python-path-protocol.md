---
id: 10938
title: "Python AOT: support path-like objects and boolean hash slots"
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
related: [10928, 10934]
---

## Problem

The upstream test_posixpath commonpath cases stop when unpacking a set of
absolute-path flags at posixpath.py:575. test_ntpath fails at its _norm
helper because os.PathLike is missing. The guest discovers 94 and 105 cases
respectively on WASI CPython 3.14.6.

## Implementation Plan

Use the verified os.py PathLike class and _fspath implementation with the
original _collections_abc._check_methods. Preserve the positional-only public
entry point. In elementsOf, preserve actual representatives when iterating
small integer hash slots, including bool keys. Keep the existing refusal
for unknown collision histories. Verify subclass checks, inherited and
disabled methods, invalid representations, mixed bool/int sets and both
path modules against the stock guest. Compare IDs and platform skips on
both direct backends in combination with the published Python PRs.

## Implementation and verification

The path bundle includes the original ntpath.py and both os.py sections.
Compile the original _Py_skiproot and _Py_normpath_and_size from the pinned
Python/fileutils.c with WASI SDK 29. The resulting kernel has no host
imports. Use explicit lengths for text and bytes with embedded NULs.

The guest output for path coercion, calls with invalid arguments, mixed
keys, splitting roots and normalizing paths matched on linear, WasmGC
and optimized native ARM64. Both PathLikeTests classes pass. The separate
native-path unittest runs with random imported before the CPython-only
driver. Full path module parity still requires stat_result construction,
filesystem encoding validation and runtime temporary-name handling.
