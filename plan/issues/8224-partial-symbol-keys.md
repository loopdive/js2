---
id: 8224
title: "Resolve program-created Symbol keys through partial built-in prototypes"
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
related: [7934, 7978, 8070]
loc-budget-allow:
  - src/backend/wasmgc/resources/native-builtin-functions.ts
  - src/runtime/wasmgc/values/builtin-function-property-bodies.ts
assignee: "ttraenkler/codex"
---

## Problem

A write to a TypedArray using Symbol("1") aborts when lookup reaches the
partially populated shared prototype. No omitted initial property can have
a key created by the program.

## Implementation

Use the realm's reserved Symbol ID range and require an authenticated
partial shape with a known parent. Apply the proof both before member
access and after an actual storage miss. Keep checking live descriptors
and following the prototype chain. Well-known symbols, unknown objects
and fixed receiver checks retain their existing handling.

## Validation

On 9d1017c86f9e5 and test262 b363f29d3c43 the eight ES2015 TypedArray
non-integer callback cases went from zero to eight verified standalone IR
passes. Compare distinct symbols with equal descriptions, deletion, a
prototype getter and setter, and inherited read-only data with Node.
