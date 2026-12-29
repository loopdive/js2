---
id: 10365
title: "Python runtime: build CPython's original sqlite3 extension for Wasm and native"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10103, 10323, 10334, 10357]
depends_on: [10364]
---

## Problem

The guest has the Python sources of `sqlite3` and `dbm.sqlite3` but lacks
`_sqlite3`. Both CPython suites skip on import. File databases also need
transaction isolation between connections in the guest filesystem.

## Implementation Plan

- Compile SQLite from a pinned, verified upstream archive and build the
  original CPython 3.14.6 Modules/_sqlite sources with the WASI SDK.
- Register the extension for embedded programs. Keep files and locks inside
  the isolated guest, including rollbacks and concurrent connections.
- Support read-only databases and journal directories. Store permission
  bits on the existing guest inodes. Keep the WASI extension ABI intact.
- Rebuild the interpreter, run focused guest regressions, and compare the
  original CPython suites on both targets with the same C test helpers.

## Result

The embedded interpreter builds SQLite 3.55.0 and CPython 3.14.6's
`Modules/_sqlite` with Clang. A second build produced identical interpreter
and library bytes. This measures the embedded runtime on Wasm and native.
Direct Python AOT coverage is separate.

- `tests/issue-10365-python-sqlite.test.ts` covers Python callbacks, binary
  data, serialization, isolation, rollback, read-only databases and journals,
  permissions and descriptor lifetime. All five programs produced the same
  output in a native executable. All 56 tests in eight project suites passed.
- With the test helpers from issue 10334, the 20 unmodified CPython suites
  below gained 661 passes per target, from 4,105 to 4,766, with no lost
  passes. The passing test IDs and multiplicities agree across targets.
  `test_sqlite3` passed 499 of 508, with nine skips for threads, subprocesses
  and 64-bit platforms. `test_dbm_sqlite3` passed 29 of 30, with one Windows
  skip. The eight database and comparison suites had no errors or failures.
- The entire selection is still incomplete. Of 6,478 tests run per target,
  there was one failure and five errors, with 1,711 skip events (including
  subtests). Three newly enabled pathlib chmod cases need a symlink fixture.
  Two existing posix errors need symlinks and one posixpath failure concerns
  invalid paths. The test runner exits nonzero and keeps the original verdicts.

```sh
pnpm -s run test:cpython "$lib" --test-modules "$work/test-modules" --timeout-ms 180000 --target both \
  test.test_sqlite3 test.test_dbm_sqlite3 test.test_dbm test.test_dbm_dumb \
  test.test_shelve test.test_contextlib test.test_datetime test.test_decimal \
  test.test_compileall test.test_filecmp test.test_py_compile test.test_stat \
  test.test_tempfile test.test_os test.test_shutil test.test_pathlib \
  test.test_zipfile test.test_posix test.test_posixpath test.test_tarfile
```
