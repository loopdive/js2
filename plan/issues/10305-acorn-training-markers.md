---
id: 10305
title: "Exclude internal training wrappers from Acorn measurements"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: testing
area: compiler
goal: performance
related: [10300]
---

## Problem

The npm timing adapter checks exported counters. The truthiness map
emits its probes as private functions. An accidentally supplied raw
training build can therefore pass the export check.

## Implementation Plan

Use the module that the builder and timer already compile. Check the
function marker in the name section in their shared npmParse adapter.
Keep validation outside the timed interval. Avoid a second decoder or
an extra compilation step. Check that normal optimized output retains
the ability to parse replacement inputs.

## Results

A fixture with a private named function and no exported counters
reproduced the missing signal. The adapter rejects that marker even
when provided with the expected benchmark entry. All seven builds
from the profile experiment accepted replacement input and returned
the expected count after the change. The focused run passed 44 tests.
The optional compiler corpus test was not selected.

The check covers the named map produced by the compiler. Manually
stripping names from an arbitrary binary can erase that evidence.
The builder keeps training binaries in memory and writes only the
optimized stages, with their digests recorded in the manifest.
