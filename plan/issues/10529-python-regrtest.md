---
id: 10529
title: "Python compatibility: use the unittest entry point for the CPython regression suite"
status: done
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: python
goal: npm-library-support
related: [10323, 10463, 10471, 10481]
---

## Problem

The embedded driver calls a TestSuite directly from a script. CPython
normally enters its test program through runpy and a test runner. The
difference is visible in the original CPython 3.14.6 tests. One module
fails at import because importlib.util is missing. In the threaded guest
the snapshot assertion in test_tracemalloc fails on a shallow traceback.

## Implementation Plan

Use the standard unittest program with the CPython quiet regression
runner. Preserve the loader diagnostics, pre-run case count, success IDs,
subtests, skips and error details. Set up the import context shared by
modules launched via python -m. No test-specific branches, flags, filters,
changed platform checks or patches to Lib/test. Verify the reported cases
on Wasm and native ARM64 and compare the IDs across the complete suite.

## Result

The driver now enters unittest through its standard program and the
CPython quiet runner. The runner owns discovery checks and the count
taken before a suite can discard its cases. The result still records
each success, subtest event and skip. The entry point imports
importlib.util just as runpy does for python -m test.

On Wasm, direct suite calls failed the original test_snapshot in
test_tracemalloc. The new entry point passed it in all three repeat
runs, with 39 successes for that module. test_build_details now loads
and reports ten upstream platform skips. The 492-module comparison
with the worker fix gained those 42 worker successes and one snapshot
success without losing a successful case. Seven report tests and the
seven project gates passed. No test source, skip or platform flag changed.

## Permanent regression coverage

Run `tests/issue-10323-cpython-reports.test.ts` for the report and
inventory checks. Run the original CPython `test_tracemalloc` and
`test_build_details` with the guest runner to reproduce the entry
point behavior.
