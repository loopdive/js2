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
also need `_testlimitedcapi`. Monitoring and interpreter tests need
`_testinternalcapi`. The buffer suite uses `_testbuffer`.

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

`build.sh <work> --test-modules` compiles 70 C translation units across
five Wasm libraries with the WASI SDK. Their sources come from the release's
Modules/Setup.stdlib.in. The test build alone exports `__assert_fail` and
`raise`. The shipped interpreter and standard library are untouched.

The loader uses the same list of module names as the build and registers
their initialization functions through the existing extension linker.
The CLI records the enabled extensions. Missing files abort the run.
The default and incomplete-build controls are in
`tests/issue-10323-cpython-reports.test.ts`. All 17 tests across the report,
native and extension suites passed.

The first three extensions enabled the previously skipped bytes and
pkgutil suites. Adding `_testinternalcapi` and `_testbuffer` reached the
class, monitoring, getpath and buffer tests. In a separate ten-module
preview with the initial three and the filesystem changes from issue
10330, both targets recorded 1,873 successes and one remaining error in
`ctypes.pythonapi.PyBytes_FromFormat`.

| Runtime | Cases started | Successes | Errors | Assertion failures | Skip events |
|---|---:|---:|---:|---:|---:|
| Standard | 1,684 | 1,332 | 114 | 0 | 315 |
| Five C test modules | 2,254 | 2,196 | 41 | 0 | 89 |

The table covers the 19 modules below on CPython 3.14.6. Wasm and native
ARM64 returned identical passing case IDs. All previous passes remain,
with 864 more cases passing per target. Counts include only returned
suites. A case can have multiple events. The code suite
fails to import because of missing ctypes symbol lookup. In a diagnostic
Wasm run, the last case started before the C API suite stopped was
`test_critical_sections_gc`. It starts three threads and waits for them,
which the single-threaded WASI guest cannot do. The runner records the
aborted module, continues with the remaining modules and returns a
nonzero exit status.

```sh
bash scripts/cpython-interpreter/build.sh "$work" --test-modules
pnpm -s run test:cpython "$lib" --test-modules "$work/test-modules" \
  --timeout-ms 90000 test.test_bool test.test_pkgutil test.test_bytes \
  test.test_traceback test.test_array test.test_dict test.test_list \
  test.test_tuple test.test_range test.test_struct test.test_class \
  test.test_fileutils test.test_monitoring test.test_capi test.test_buffer \
  test.test_code test.test_getpath test.test_opcache test.test_optimizer
```
