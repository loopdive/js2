---
id: 10368
title: "Python runtime: resolve symbolic links in the private WASI filesystem"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: python
goal: npm-library-support
related: [10153, 10323, 10334, 10357]
depends_on: [10365]
---

## Problem

The guest rejects symlink creation. This prevents CPython from building
pathlib fixtures and testing operations on links and their targets. The
current path normalization also treats malformed WASI paths as missing.

## Implementation Plan

- Move component lookup out of files.c. Resolve links from the containing
  directory inside the guest, bound expansion and distinguish operations on
  a directory entry from those that follow links.
- Share link targets across hard links with the existing inode store. Check
  the resolved path before any write to protect packaged sources.
- Test relative and absolute targets, cycles, directory descriptors,
  permissions and immutable paths. Compare unmodified CPython suites by
  test name on both Wasm and native, including SQLite regressions.

## Result

`tests/issue-10368-python-symlinks.test.ts` covers the new resolver,
including link expansion before parent traversal, a directory that is
itself a symlink, dangling links and the separation between raw temporary
filenames and UTF-8 compiler paths. All four programs printed identical
output on Wasm and native. The nine project suites passed all 60 tests.
The interpreter and library rebuilt byte for byte with the same toolchain.

The official CPython 3.14.6 runner with five C test helpers gained 236
passes on each target, from 5,015 to 5,251 of 6,750 tests run. All previous
passes remain and the passing IDs agree across targets. The six errors and
failures in pathlib, posix and posixpath from issue 10365 are resolved.
These results measure the embedded interpreter and C runtime.

The 25-module selection adds `test_glob`, `test_genericpath`,
`test_fileinput`, `test_zipimport` and `test_gzip` to the 20 modules in
[the SQLite comparison](10365-python-sqlite.md). It still exits nonzero
with two pre-existing ZIP64 file-size errors and 1,503 skip events,
including subtests. No upstream tests or fixtures were changed.
