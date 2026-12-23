---
id: 8226
title: "Construct TypedArray species with the original arguments"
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
related: [8098, 8108]
assignee: "ttraenkler/codex"
---

## Problem

The Prepared path refused a user-defined species instead of constructing
the result for TypedArray map, filter, slice and subarray.

## Implementation

Read constructor and Symbol.species in order and use the exemplar default
for a nullish species. Reuse TypedArrayCreate. Pass the original buffer,
offset and count for a view, or one length for an allocation. Validate
the returned TypedArray and enforce the minimum length only for a single
length argument. Retain the guards on unsupported realm constructors.

## Validation

Standalone IR on 7b39d85a008c1 and Test262 b363f29d3c43 passed 51 of
56 ES2015 cases versus 29 before, with no lost passes. Five remaining
failures concern dynamic constructor arguments, the ArrayBuffer prototype
and abrupt completion. Compare constructor identity, view arguments,
short and non-TypedArray results and species redefinition against Node.
