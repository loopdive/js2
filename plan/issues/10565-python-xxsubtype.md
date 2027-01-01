---
id: 10565
title: "Python tests: load the original CPython xxsubtype extension"
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10438]
depends_on: [10534]
---

## Problem

The test interpreter omits the original xxsubtype extension. CPython's
test_descr therefore skips coverage for C-defined list and dictionary
subclasses and for their static and class methods.

## Implementation Plan

Use the single shared test extension manifest. Resolve CPython's sources
through Modules/Setup.stdlib.in and the existing WASI SDK build. Keep the
production package unchanged. Update the runner example and describe which
tests require a rebuilt module directory.

Compare individual results of test_descr, test_xxlimited and test_hmac
with the preceding run. Verify separate test builds with and without
threads, run the report tests, and check native ARM64 -O3 alongside Wasm.

## Result

The shared manifest loads xxsubtype for tests only. The original C module
enables four previously skipped cases in test_descr. Wasm and ARM64 -O3
reported identical rows across test_descr, test_xxlimited and test_hmac.
Of 323 tests, 311 passed, ten skipped and two had expected failures.
There were no unexpected failures or lost successes. The production
package did not change.

The single-threaded control with the same interpreter and nine existing
libraries recorded 307 successes. Adding xxsubtype produced the same
311 as the threaded builds. An outdated module directory was rejected
before discovery. All seven report tests and seven project gates passed.

Permanent checks in tests/issue-10323-cpython-reports.test.ts verify
that a missing extension stops discovery and that the production
interpreter excludes the C test modules. For the upstream subclass
cases, run the threaded command in tests/dogfood/cpython/README.md
with test.test_descr and test.test_xxlimited. Removing xxsubtype.so
from a copy of that build must reject it before discovery.
