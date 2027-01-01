---
id: 10960
title: "Python AOT: use CPython's _bisect extension with staged objects"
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
related: [10953, 10955, 10950]
---

## Problem

The Python implementation of bisect is bundled, but a fresh import of
_bisect cannot provide its C functions. As a result the C variants of
test_bisect cannot exercise the same implementation as the WASI guest.

## Implementation Plan

- Compile the original CPython 3.14.6 search and insertion functions with
  the pinned WASI toolchain. Verify the source and Argument Clinic header.
- Supply Python sequence, key, comparison and insertion operations from
  the evaluator. Isolate handles across recursive calls and exceptions.
- Preserve explicit import blocking. Lower runtime scalar sequences with
  the typed frontend's original Lib/bisect.py after converting C bounds.

## Implementation and verification

The shared module factory owns complete extension namespaces. The build
checks the seven permitted compiler callbacks. The callbacks and object
handles do not enter the emitted application.

Checked direct imports, re-entrancy, reflected comparisons, index overflow,
runtime arguments and list subclasses against the original WASI guest.
On the combined Python branches the 20 C and 20 Python methods tested in
one suite passed with the guest's exact IDs on linear Wasm, WasmGC and
ARM64 -O3. The strict 46-case module remains refused. Both variants of
test_insort, test_random and test_vsBuiltinSort still need dynamic list
diagnostics, exception handling and string membership respectively.
