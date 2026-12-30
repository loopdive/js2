---
id: 10415
title: "Python runtime: preserve CPython builtin signatures and offline pydoc help"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10103, 10323, 10364]
depends_on: [10413]
---

## Problem

The CPython interpreter is configured with --without-doc-strings. This
removes documentation and the Argument Clinic signatures of builtins.
The official inspect and pydoc tests explicitly skip such builds.
Separately, library.mjs omits the pydoc_data package that supplies
the original help topics and module links.

## Implementation Plan

- Use upstream CPython's docstring configuration for both the production
  runtime and the separate C test build. Reuse the configure cache check
  in scripts/cpython-interpreter/build.sh to detect incompatible old
  builds. Keep build_settings.py as the sole source of guest feature flags.
- Pack the original pydoc_data package through the regular Lib traversal
  in scripts/cpython-interpreter/library.mjs. Test real builtin signatures,
  parameter binding, and offline help with the shipped library.
- Compare unmodified CPython 3.14.6 test modules with the previous build
  at bd9a5b721806b9 on Wasm and native ARM64 at -O3. Record changed
  success IDs, skips and failures. Check module size, ABI, cached builds
  and all other packaged library entries. Do not change test selection,
  skip conditions, or guest capabilities.
- Follow-up from the CPython 3.14.6 run on 2026-12-28. With docstrings,
  test_synopsis_sourceless reads the compiled file for a frozen module.
  The source is installed but its bytecode is missing. Factor the late
  import cache out of src/compiler/python-interpreter/program.ts into
  RunningInterpreter.withBytecode in instance.ts. Use it from the
  compiler and from tests/dogfood/cpython/snapshot.mjs. Have CPython
  compile installed source files for loaded frozen modules in the
  disposable instance. Preserve the guest's original import state and
  write protection. Test more than one module, reproducibility and cost.
  Pass the restored instance on to the program directly to avoid storing
  and opening it again on a cache miss.

## Result

Both CPython builds now retain the upstream C documentation and
Argument Clinic signatures. The existing cache check rejects an old
configuration without docstrings. The library packs all four original
pydoc_data files. Of the 544 previous entries only the WITH_DOC_STRINGS
setting in the guest sysconfig changed. No host files are required at
runtime.

The compiler and the CPython runner now share the same bytecode step.
A disposable instance loads the late imports and asks CPython's source
loader to compile the installed sources of loaded frozen modules.
Only the resulting cached files enter the saved instance. The program
keeps its previous import state, cache path and write restrictions.
Passing that instance directly to the program avoids a second round
of encoding and instantiation. An inspect example produced identical
bytes on cache hits, misses and uncached runs. Its frozen caches added
59,075 bytes. The two test snapshots remained byte-identical across
the optimization.

The shipped interpreter grew from 10,576,121 to 10,964,153 bytes and
its minimum memory from 316 to 322 pages. Its three imports and 4,067
export names and kinds, including all exported function signatures,
are unchanged. The packed library grew from 1,613,670 to 1,724,932
bytes. The guest still uses 32-bit WASI on both targets.

The unmodified CPython 3.14.6 tests ran on Wasm and native ARM64 macOS
using Apple Clang 21 at -O3. With five original C test extensions and
the verified hashlib data, all 15,054 prior successes in a selection
of 100 modules were retained on each target. 15,194 cases now pass
in 17,667 starts. The 140 new successes span 16 modules.

| Module | Previous passes | Passes per target |
| --- | ---: | ---: |
| test_inspect.test_inspect | 300 | 345 |
| test_pydoc.test_pydoc | 78 | 111 |
| test_builtin | 118 | 132 |
| test_decimal | 709 | 722 |
| test_hmac | 142 | 142 |

This comparison still has 135 errors, 2,392 skip events and a module
import error. No assertion failed. CPython skips the former doctest
CLI failure because all its examples skip. It does not count as a
success. Without the test extensions the seven production modules
started 1,134 cases per target, with 941 passes and 109 errors.
test_pydoc now has no errors in either build. test_hmac retains
exactly three large-memory skips. The runner correctly exits 1.

Use the commands in tests/dogfood/cpython/README.md with the verified
data cache and --timeout-ms 900000. The seven production modules are
test.test_hmac, test.test_inspect.test_inspect, test.test_pydoc.test_pydoc,
test.test_ssl, test.test_sax, test.test_site and test.test_hashlib.
The local regression run passed 140 tests across 22 files with one
Linux x64-only skip.
