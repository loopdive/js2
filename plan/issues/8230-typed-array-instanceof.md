---
id: 8230
title: "Follow inherited Symbol.hasInstance on the shared TypedArray constructor"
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
related: [7934, 8224, 8226]
loc-budget-allow:
  - src/backend/wasmgc/resources/native-builtin-functions.ts
assignee: "ttraenkler/codex"
---

## Problem

With Symbols in the program, instanceof consults Symbol.hasInstance.
The partially populated shared TypedArray constructor traps on a miss
before lookup can reach Function.prototype.

## Implementation

Add the exact well-known symbol to the existing proven own misses for
the shared constructor singleton. Its initial own keys do not include
Symbol.hasInstance. An installed own descriptor is still read first.
The small addition belongs in the existing backend singleton table.

## Validation

Compare matching and mismatched element types, an installed getter and
its deletion against Node. Check the standalone IR map, subarray and
null-iterator constructor cases on ea766f19e88d4, Test262 b363f29d3c43.
