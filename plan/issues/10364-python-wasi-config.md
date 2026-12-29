---
id: 10364
title: "Python runtime: expose the embedded WASI interpreter's real build settings"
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
related: [10103, 10323, 10334]
depends_on: [10357]
---

## Problem

The embedded interpreter advertises a nonexistent executable. CPython's
platform.libc_ver opens it while importing test_posix. The guest also has
an empty _sysconfigdata table, so packages cannot discover the interpreter's
ABI or the size of C types. Its library directory is missing from sys.

## Implementation Plan

- Let CPython resolve sys.executable in the isolated guest and expose its
  existing library directory through PyConfig.
- Reuse the CPython Makefile and pyconfig.h parser for both extension builds
  and the guest. Keep host paths and build-machine details out of the bundle.
- Verify the packaged interpreter, compare official tests on Wasm and native
  with identical C test helpers, and record remaining limits.

## Result

The embedded interpreter now lets CPython discover its executable and
sets its standard library directory to the directory already on sys.path.
The bundled _sysconfigdata comes from the same Makefile and pyconfig.h
as extension builds. The guest gets target ABI, feature and linker settings.
The package builder keeps its full settings, including local build paths.

`tests/issue-10103-python-interpreter.test.ts` checks the guest against
struct, _imp and its actual library directory. The regenerated interpreter
and packed library were byte-reproducible. Only _sysconfigdata changed among
546 library files. The extension builder's two settings files were unchanged.

The official CPython 3.14.6 runner compared ten modules on Wasm and native
ARM64 with the same five C test extensions. Both targets gained the same
47 passing IDs, from 1,255 to 1,302. No previously passing test was lost.
test_posix now loads and contributes 36 passes. test_sysconfig gained nine,
test_platform and test_sys one each. Of 1,832 tests run, three error events
and one failure remain. They concern symlinks, network access and the
WASI thread model. test_subprocess still skips at module level.
