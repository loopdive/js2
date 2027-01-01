---
id: 10928
title: "Python AOT: resolve symbolic and hard links in the staged filesystem"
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
related: [10819, 10368]
---

## Problem

The original test_genericpath, test_glob, test_ntpath and test_posixpath
stop in the symlink capability check. The staged posix module flattens
paths before lookup and always treats directory entries as non-links.

## Implementation Plan

Resolve paths component by component in the virtual namespace shared by
stat, open and directory operations. Distinguish operations that follow
the final component from those that act on the link. Keep hard links on
the existing node and match the reference guest's descriptor behavior.
Test dangling, cyclic and relative paths against WASI CPython 3.14.6.
Compare original unittest IDs for both AOT backends, including all 25
test_genericpath cases and the neighboring fnmatch suite.

## Result

Added component-wise lookup, shared file identities, writable directory
operations and named pipes to the private filesystem. CPython's directory
helpers, environment mappings, MutableMapping methods and deprecation
warnings supply the operations used by the upstream path suites.

The combined Python work passed all 25 test_genericpath and 24 test_fnmatch
tests on linear and WasmGC. test_glob matched the reference's 22 passes
and two Windows-only skips per backend. Skips are excluded from complete
module totals. Full posixpath and ntpath parity remains unverified.
