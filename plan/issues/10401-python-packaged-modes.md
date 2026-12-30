---
id: 10401
title: "Python runtime: preserve readable modes when compiling packaged libraries to bytecode"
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
related: [10323, 10365]
depends_on: [10397]
---

## Problem

The two test_implicit_files_with_compiled_importlib cases in CPython 3.14.6
test_importlib fail when the guest imports a bytecode-only copy of
importlib.resources. The guest allows reads of packaged Python sources, but
stat and fstat report mode 000. CPython's _calc_mode adds owner write access.
The resulting file in /tmp is write-only (0200) and importing it fails.

## Implementation Plan

- In scripts/cpython-interpreter/modes.c, share the conversion of WASI file
  types and guest permission bits for the path and descriptor forms of stat.
  Expose the actual permissions of read-only packaged inputs and implicit
  directories. Keep /dev/null usable for reads and writes. Preserve the inode
  modes of temporary files and all existing metadata mutation checks.
- Test permissions via stat, lstat, open descriptors and symlinks in
  tests/issue-10153-python-temporary-files.test.ts. Run py_compile on an
  original library module and load the resulting bytecode without its source.
  Verify read-only paths still reject writes and chmod.
- Rebuild production and test runtimes with the same WASI SDK. Verify both
  upstream test_importlib cases and retain all previously successful test
  IDs for the 47 modules on Wasm and native ARM64. Compare the skip and error
  events independently. Leave the CPython library and upstream tests intact.

## Result

Both original disk and ZIP tests for compiled importlib.resources now pass.
A production probe saw mode 0444 on the source and 0644 on its compiled
copy, which could then be opened. Modifying the packaged source remains
forbidden. The compressed library is byte-identical. The interpreter grew
by 101 bytes.

All 86 project tests in 13 suites passed. On each of Wasm and native ARM64,
the unchanged CPython 3.14.6 selection of 47 modules gained exactly these two
passes, from 8,869 to 8,871 in 10,652 started cases. No prior successes were
lost. The missing os.pipe in test_capi and 1,798 skip events including
subtests still prevent a clean run.
