---
id: 10460
title: Propagate length demand into nested text builders
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

The outer length version counts appends but still asks a nested
conversion function for all the characters. An assignment expression
then tests the text for emptiness and appends the stored value.

## Implementation Plan

In src/ir/passes keep the existing length-version proof and its checks
for overflow after each append. Allow the same accumulator returned
through a final string cast. Use a single cache for direct and nested
length versions and keep the code growth budget. Recognize local
short-circuit uses in a separate module. Keep effects and the original
string result for any other consumer. Use the existing allocation and
copy helpers. Do not duplicate the general builder transformation or
add any runtime API. Test non-BMP text, empty results, conversions,
throwing operations, retained content and size mode in both backends.
Measure real package code at a million invocations and check a control.

## Result

A demand for length crosses one local assignment and an optional
dispatch entry. Each arm must yield an actual string. Only after all
arms pass does the compiler emit the private versions. A single
cache owns the copies. Size mode remains unchanged. Typed builders
count source values surviving the removal of carrier aliases, with a
separate bound on analysis. The check for a sole read uses the packed
slot analysis and counts write positions.

Both backends pass the new tests and the existing length and identity
suites with allocation verification (63 tests). The native clsx 2.1.1
comparison rotates fresh processes, supplies seed and count at runtime,
and checks both warm-up and timed sums. The PR reports the isolated
measurements alongside the joint build and its additional code size.
