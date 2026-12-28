---
id: 10330
title: "Python runtime: clean up missing bytecode and timestamp new cache files"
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
related: [10103, 10153, 10156, 10323]
---

## Problem

The official CPython test helper import_helper.forget removes possible
bytecode files under each sys.path entry. An absent path under /program
produces EROFS because the guest tests write access before existence.
That breaks missing-file cleanup across otherwise unrelated tests. When
test_runpy archives a file written by py_compile, the bytecode timestamp is
the Unix epoch. An ordinary ZIP archive cannot represent dates before 1980.

## Implementation Plan

- Check the source of a removal in the C filesystem before checking its
  permissions. Keep existing files and folders in the packaged tree immutable.
- Give runtime writes to the bytecode folder the same clock as writes in
  /tmp. Keep the compiler's preloaded bytecode deterministic.
- Restrict the separate bytecode cache to the compiler. A program that
  deletes a folder must also delete that folder's cached modules.
- Check the parent of a new entry so that archive extraction reports a
  regular file in place of a directory.
- Rebuild CPython with the pinned WASI toolchain. Verify missing, protected
  and writable paths using the actual interpreter.
- Rerun the affected original CPython tests on Wasm and native, and report
  any remaining failures separately.

## Result

The C runtime checks a source path for existence before applying write
protection. Creation and rename destinations share the parent check. A
packaged file or implicit folder has a fixed timestamp of 2000-01-01 UTC
so it can go into a ZIP archive. Files written by a running program use
its clock.

Only the compiler's disposable instance uses `/bytecode`. It copies just
the compiled modules into their normal `__pycache__` paths in the stored
image. CPython sees its default cache layout at run time. Previously,
deleting and recreating a directory could leave stale bytecode behind.
The regression tests check a late import with an audit hook and compare
the bytes of two builds. All 25 tests in five interpreter suites pass.
The permanent reproductions are in
`tests/issue-10153-python-temporary-files.test.ts` and
`tests/issue-10156-python-bytecode.test.ts`.

The WASI SDK 29 build used relative CPython source paths, the same source
date and the Linux SDK's compiler runtime. Rebuilding the unchanged sources
on macOS produced the exact checked-in Wasm bytes. The modified interpreter
keeps the same 3 imports and 4,065 exports. The compressed library is
byte-identical. A local Wasm measurement of 1,200 create, write, rename
and unlink cycles took a median 5.06 ms before and 4.71 ms after across
12 samples per build.

With the runner from #10323, each target started 1,450 cases from the
unmodified CPython 3.14.6 suite at 90 seconds per module. The passing
case IDs are identical on Wasm and native ARM64. Each gained 44 successes,
from 981 to 1,025, with every prior success retained. Error events fell
from 158 to 88 and assertion failures from 3 to 1. Skip events rose from
426 to 429 as three cases reached their subprocess requirement. A single
case can have multiple events.

The remaining errors came from the missing `_testcapi` module (86) and
the file size limit (2). The doctest CLI still fails. The entire pkgutil
module skipped for lack of `_testmultiphase`. This is a focused runtime
comparison under the WASI ABI. Python code ran in the compiled interpreter.

```sh
pnpm -s run test:cpython /path/to/Python-3.14.6/Lib --timeout-ms 90000 \
  test.test_bdb test.test_doctest test.test_runpy test.test_support \
  test.test_traceback test.test_cmd_line_script test.test_zipfile \
  test.test_py_compile test.test_importlib test.test_pkgutil test.test_zipimport
```
