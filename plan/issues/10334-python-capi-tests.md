---
id: 10334
title: "Python tests: load CPython's original C test extensions on both targets"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: test
area: testing
language_feature: python
goal: npm-library-support
depends_on: [10323]
related: [10120, 10330]
---

## Problem

The standard interpreter excludes test-only C modules. The official
traceback suite needs `_testcapi.exception_print`, and the pkgutil suite
skips on import without `_testmultiphase`. Tests that use the limited API
also need `_testlimitedcapi`.

## Implementation Plan

- Add a separate build mode to scripts/cpython-interpreter/build.sh.
  Compile the release's own source lists with the existing WASI extension
  compiler. Provide the required C runtime exports in that build alone.
- Give scripts/check-cpython.mjs an explicit test build directory. Load the
  extensions before CPython initialization through the existing shared
  library linker. Report the selection on both targets.
- Verify that incomplete builds fail and that the ordinary run needs no C
  toolchain or extra files. Compare the original suites on Wasm and native
  ARM64. Keep production assets unchanged.

## Result

`build.sh <work> --test-modules` compiles the 39, 23 and 1 C translation
units of `_testcapi`, `_testlimitedcapi` and `_testmultiphase` into separate
Wasm libraries with the WASI SDK. Their sources come from the release's
Modules/Setup.stdlib.in. The test build alone exports `__assert_fail` and
`raise`. The shipped interpreter and standard library are untouched.

The loader uses the same list of module names as the build and registers
their initialization functions through the existing extension linker.
The CLI records the enabled extensions. Missing files abort the run.
The default and incomplete-build controls are in
`tests/issue-10323-cpython-reports.test.ts`. All 17 tests across the report,
native and extension suites passed.

For CPython 3.14.6 on macOS ARM64, both targets gave the same passing test
IDs in each of these comparisons. All previous passes were retained.

| Runtime | Cases started | Successes | Errors | Assertion failures | Skip events |
|---|---:|---:|---:|---:|---:|
| Standard | 1,589 | 1,317 | 114 | 0 | 235 |
| C test modules | 1,927 | 1,863 | 41 | 0 | 95 |
| Local preview with the filesystem changes from issue 10330 | 1,927 | 1,873 | 1 | 0 | 95 |

These are focused results from the C interpreter, with multiple events
possible per case. The new modules enable the previously skipped bytes and
pkgutil suites. The combined preview still lacks symbol lookup for
`ctypes.pythonapi.PyBytes_FromFormat` in test_bytes. The runner correctly
returns a nonzero exit status for an incomplete selection.

```sh
bash scripts/cpython-interpreter/build.sh "$work" --test-modules
pnpm -s run test:cpython "$lib" --test-modules "$work/test-modules" \
  --timeout-ms 90000 test.test_bool test.test_pkgutil test.test_bytes \
  test.test_traceback test.test_array test.test_dict test.test_list \
  test.test_tuple test.test_range test.test_struct
```
