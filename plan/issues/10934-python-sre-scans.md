---
id: 10934
title: "Python AOT: reuse immutable text across regex matches"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10623, 10928]
---

## Problem

The upstream path tests call expandvars with 100,000 substitutions.
The original posixpath and ntpath code uses re.sub with a Python callback.
A CPU profile of the staged compiler shows itemOf, lengthOf and SRE execute
repeatedly traversing the whole subject. A 4,000-match posixpath probe
took 1,755 ms of process CPU in the profiled baseline.

## Implementation Plan

Share a code point view in staged/indices.ts between itemOf and lengthOf.
Use direct indexing for BMP strings and keep supplementary characters whole.
Reuse a bounded Wasm workspace for immutable subjects in standard/sre.ts,
preserving capture offsets, validation and the work limit. Exercise nested
callbacks, changing byte buffers, memory growth, slices and errors. Compare
the original large path tests with the embedded CPython 3.14.6 guest on
both direct backends in combination with the published filesystem work.
Measure repeated substitutions against the original implementation.
The smaller path cases also call string constants under assertRaises.
Route non-callable values through Python TypeError in Evaluator.call,
retaining refusal for unavailable modules and unsupported annotations.

## Verification

The original test_expandvars_large cases in PosixCommonTest, NtCommonTest
and TestNtpath are the acceptance runs. Each uses n = 100,000. Run them
against the guest with the original library files, including the filesystem
and environment support from PR #10688 and the Python changes through #10683.
The new regression suite also covers retained independent matches, nested
scans, mutable byte buffers, Python call errors and astral text on both
backends. The full path suites still have outstanding set ordering and
PathLike work.
