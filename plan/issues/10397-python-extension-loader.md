---
id: 10397
title: "Python runtime: load multiple CPython initializers from the same Wasm library"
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
related: [10120, 10323, 10334, 10384]
depends_on: [10393]
---

## Problem

The CPython 3.14.6 guest reports six errors in test_capi on Wasm and native
ARM64. Five calls in Test_ModuleStateAccess ask ExtensionFileLoader for a
second initializer at the origin of _testmultiphase. The Wasm library already
exports all 29 initializers. The current linker exposes just one to Python,
as a built-in without a file. The remaining error starts at os.pipe.

## Implementation Plan

- Teach SharedLibraries.load in src/link/shared-libraries.ts to place the
  selected function exports of a library in the existing indirect table.
  Preserve the same addresses when storing the program. Keep CPython naming
  and signature checks in src/compiler/python-interpreter/instance.ts.
- Preserve the original extension paths in packages.ts and program.ts.
  Register read-only guest files and their PyInit_ and PyInitU_ functions.
  Let CPython find and initialize modules, including repeated loads under
  different names. Use the same path for the five official test libraries
  in tests/dogfood/cpython/snapshot.mjs.
- Replace the extra built-in registration in scripts/cpython-interpreter/program.c
  with file-scoped lookup in symbols.c. Reuse guest path resolution and
  function placement. Keep the existing process symbol set isolated.
  Host files, guest-created copies and other libraries cannot supply symbols.
- Add a real C fixture and regression cases in tests/issue-10120-python-extensions.test.ts.
  Verify origins, import timing, package paths, multiple initializers, missing
  and unrelated symbols, symlinks, and use after the snapshot is restored.
  Measure output size and compiler cost with and without extensions.
- Rebuild production and test interpreters with WASI SDK 29. Compare individual
  successes, errors and skips for the 46 original modules on both targets
  against the 7,712 previous successes. Check test_importlib separately.
  Require the five failing cases to run and pass unchanged. Check ordinary
  C, C++, Rust, ctypes and package loading against the same production build.

## Result

The guest now links the defined initializer functions with the existing
indirect table and gives CPython the original read-only .so file. dlopen
looks up the file's inode via stat. dlsym separates that file's initializers
from all other guest images and the host program's own Python C API.
CPython sets the origin, handles Unicode names and owns module state.
No guest-provided or host library is loaded dynamically.

The review identified two reproducible edge cases. A tagless duo.so was
filtered out, and a relative name ignored os.chdir. The package filter
now accepts the normal untagged suffix for Wasm, and stat shares the
path resolution used by the rest of the guest. The new tests cover both.
All 85 focused tests in 13 project suites passed. A production C extension
probe produced the same 12 lines on Wasm and native ARM64.

The official CPython 3.14.6 runner reports the same 8,869 passes in 10,652
started cases on both targets across the 47 modules. The 8,864 prior
successes all remain. The five Test_ModuleStateAccess errors became five
passes. test_capi has 928 passes of 1,120 with one os.pipe error and
191 skips. test_importlib still has two errors importing a bytecode-only
copy of importlib.resources. There are 1,798 skip events including subtests.
The runner exits 1. The original C library _testmultiphase is byte-identical.
The five new passes were also reproduced with the previous five C libraries
and the new loader on Wasm.

The production interpreter grew by 236 bytes. The packed Python library
did not change. The guest stores a readable copy of each extension along
with its linked code. The C++ fixture program grew by 154,712 bytes and
the Rust fixture program by 145,929 bytes. Median compiler thread CPU time
over 17 interleaved pairs in milliseconds was 452.112 to 444.416 without
extensions, 649.147 to 632.966 with tally and 625.403 to 631.999 with words.
These timings include snapshot construction.
