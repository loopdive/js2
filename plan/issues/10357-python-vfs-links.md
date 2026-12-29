---
id: 10357
title: "Python runtime: share file identity and metadata across WASI hard links"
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
related: [10153, 10323, 10334]
depends_on: [10330]
---

## Problem

The guest C runtime returns EROFS for every WASI path_link call. CPython
uses os.link to deduplicate bytecode across optimization levels. The
3.14.6 test.test_compileall module reports 18 errors on both targets
when run with its C test helpers. The current inode numbers depend on the
path, so two names for one file would still appear to be different files.
The directory entry also stores a single time for all three stat fields.
CPython needs independent access and modification times and distinguishes
per-open flags from metadata shared by all names for a file.

## Implementation Plan

- Keep names in the sorted directory table and share contents, timestamps
  and identity across links. Preserve open files after unlink and replacement.
- Implement hard links between writable paths and reject directories,
  nonexistent paths, existing destinations and read-only package files.
- Use the same device type and inode in stat, fstat and directory listings.
  Keep the nonblocking and append flags on the open file description.
  Check directory and exclusive creation constraints before creating a file.
- Rebuild the guest interpreter with the pinned SDK and verify the original
  artifact first. Exercise aliasing, link counts and lifetimes on Wasm and native.
- Compare the affected official CPython tests with the same C helpers.

## Result

The sorted table now owns names. An inode owns the bytes, timestamps and
link count. A removed entry lives until its last open handle closes, even
when another file already has its old name. The compiler copies a four-word
view when enumerating the cache. Packaged files remain read-only.

The previous interpreter rebuilt byte-for-byte before the change. The new
one was built with CPython 3.14.6 and WASI SDK 29. The three new cases in
`tests/issue-10153-python-temporary-files.test.ts` exercise shared contents,
errors, timestamps and flags.

The official runner with the same five C test extensions and a 90-second
limit per module ran 2,683 tests per target on Wasm and native ARM64.
Both gained the same 33 passing test IDs, from 1,458 to 1,491. No passing
ID was lost. Failures fell from 14 to zero and errors from 27 to zero.
The nine modules were test_compileall, test_filecmp, test_py_compile,
test_stat, test_tempfile, test_os, test_shutil, test_pathlib and test_zipfile.

Only test_filecmp passed in full. The 1,194 skip events per target include
subtests. Two test_py_compile cases now run because /dev/null reports a
character device. Two test_compileall cases reach their subprocess skip.
The native test depends on the guest imports in the official runner branch.
