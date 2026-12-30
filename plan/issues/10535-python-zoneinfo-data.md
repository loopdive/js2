---
id: 10535
title: "Python runtime: package the original time zone database for zoneinfo"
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
related: [10103, 10323, 10471]
---

## Problem

The private guest has no system time zone database. CPython 3.14.6
test_zoneinfo reports 28 skips for the absent tzdata distribution. The
current library packer only represents text. Treating TZif resources
as UTF-8 would alter their timestamps and offset tables.

## Implementation Plan

Use the Python project's pinned tzdata wheel for the standard zoneinfo
resource lookup. Check the SHA-256 digest on every build, including the
cache. Keep package metadata, license files and all zone rules intact.
Extend scripts/cpython-interpreter/library.mjs and
src/compiler/python-interpreter/program.ts to represent binary resources
alongside existing text entries. The tests must exercise the installed
package in an ordinary saved program, observe daylight-saving transitions
and compare the complete official test_zoneinfo run with the previous
results on Wasm and native ARM64. Preserve CPython's test files, discovery
and skip policy.

## Result

The library now carries text or byte arrays. The packer shares one loader
for generated data. The runner reports the tzdata version found in the
distribution metadata. The 633 files from the default 2026.6 wheel were
verified byte for byte in both libraries, including licenses. The previous
548 files were unchanged. A corrupted cached wheel was rejected. The
ordinary Brotli archive grew by 101,857 bytes.

The default release uses IANA 2026f. On Wasm and native ARM64 -O3,
test_zoneinfo ran 261 cases with 254 passes and one skip. Six cases
reported 26 failing subtests. The same 26 subtests failed on host
CPython 3.14.7 running the 3.14.6 tests with that wheel. CPython's
reference data in Lib/test/test_zoneinfo/data/zoneinfo_data.json is
versioned 2020a. The separately selected 2020.1 wheel matches those
fixtures. With that wheel both targets passed 260 of 261 cases, up from
209 of 239 without the package. One case requires subprocess support.
No fixture, test source, or skip rule was changed.
