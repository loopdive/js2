---
id: 8228
title: "Preserve TypedArray constructor provenance through local aliases"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7961, 8226]
assignee: "ttraenkler/codex"
---

## Problem

A conditional chooses between Int8Array and Int16Array. The local holds a
realm function but flow checking treats new through that alias as a typed
call and rejects the array argument against the Iterable overload.

## Implementation

Classify a pristine realm TypedArray constructor as a carrier on the
dynamic lane. Let the existing provenance walk handle bindings and
conditional choices. Keep contextual checks for typed calls intact.

## Validation

Compare both choices against Node using values with different signed
widths. On top of the species change in #8226, the four ES2015
returns-another-instance cases move from two passes to four, verified
standalone IR on Test262 b363f29d3c43.
