---
id: 10534
title: "Python tests: load CPython's limited API examples and regression extension"
status: done
completed: 2026-12-30
created: 2026-12-29
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10438, 10530]
---

## Problem

The CPython 3.14.6 compatibility run skips test_xxlimited and
test_xxtestfuzz at import time. The shared list of C test libraries
does not include the two limited API examples or the extension for
the upstream regression smoke test.

## Implementation Plan

Use the existing Modules/Setup.stdlib.in source resolver for xxlimited,
xxlimited_35 and _xxtestfuzz. Keep these shared libraries out of the
production runtime. Document the rebuild in tests/dogfood/cpython/README.md.
Check both official modules, the other extension tests and the registered
module names in the report on Wasm and native ARM64 with -O3. Preserve
upstream sources and skips. Validate the single-threaded build as well.

## Result

Adding the three names to the existing shared manifest enables all 16
test_xxlimited cases and the upstream test_xxtestfuzz smoke case. The
threaded interpreter loads all nine libraries on Wasm and native ARM64
-O3. The shipping interpreter and the runner need no additional code.
The single-threaded build also passed all 17 new cases. A control on the
same single-threaded interpreter with the previous six libraries produced
the same four pending-call errors in test_capi because that configuration
cannot create threads. Those errors are absent with the threaded build.

## Permanent regression coverage

`tests/issue-10323-cpython-reports.test.ts` checks that the standard
runtime excludes test libraries and rejects an incomplete test build.
Run `test_xxlimited` and `test_xxtestfuzz` through the CPython runner
with the rebuilt manifest to exercise the three added libraries.
