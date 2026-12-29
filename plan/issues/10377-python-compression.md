---
id: 10377
title: "Python runtime: build CPython's LZMA and Zstandard modules"
status: done
created: 2026-12-28
updated: 2026-12-29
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
depends_on: [10375]
---

## Problem

The original CPython archive libraries skip 266 tests and subtests in
`test_tarfile`, `test_zipfile` and `test_shutil` because the interpreter
does not provide `_lzma` or `_zstd`.

## Implementation Plan

- Build liblzma and libzstd from pinned sources for the single-threaded
  guest. Use CPython 3.14.6's original extension code on both targets.
- Exercise streaming, errors, interoperability and the archive libraries
  against the rebuilt production interpreter.
- Compare the official archive and compression tests and check for losses
  across the original 25 runtime and standard library modules.

## Result

The guest builds CPython's original `_lzma` and `_zstd` with liblzma from
XZ Utils 5.8.4 and Zstandard 1.5.7. The libraries run single-threaded.
Both compile from verified archives in fresh build directories. The build
also preserves both `compress.c` objects from zlib and bzip2.

The same 25 official modules as in [issue 10375](10375-python-zip64.md)
gained 262 passes per target. Of these, 196 are in tarfile, 64 in zipfile
and two in shutil. No previous successes were lost. The two additional
modules contribute 120 successes in test_lzma and 114 in test_zstd.

Across 27 modules, Wasm and native ARM64 reported identical passing test
IDs with the same multiplicities. Each ran 6,990 tests with 5,749 passes,
no failures or errors and 1,247 skip events including subtests. The runner
correctly reports an incomplete selection. A separate Darwin toolchain
build matched the results for the five compression and archive modules
and test_sqlite3. After integrating the revised ZIP64 storage on
2026-12-29 all 69 tests in 11 project suites passed, including
tests/issue-10377-python-compression.test.ts and
tests/issue-10375-python-zip64.test.ts. Repeating the 27 official
modules on both targets reproduced every reported row. A separate
relink with both compress.c objects reproduced the production and
test binaries byte for byte.
