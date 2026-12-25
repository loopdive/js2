---
id: 9282
title: "Prepared path: each nested conditional doubles the compile time"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [5092, 7354, 8538]
---

# #9282 — `a ? x : b ? y : c ? z : …`

## Problem

A chain of conditionals whose arms are objects compiles in a time that doubles with each link: 17 links took 5.7 s, and
25 would take over 20 minutes. Generated code and hand-written tables have such chains.

`mayYieldCarrier` walks both arms of a conditional and, where neither may yield the dynamic value, asks whether the
conditional is one of mixed primitives (#5092). That claim starts with the same walk over the same arms.

## Implementation Plan

- `yieldedValues` (`src/ir/analysis/carrier-expression.ts`) tells `CarrierLeaves.conditional` that the walk has just
  found no such arm. The answer then needs only the arms' types (`typedMixedPrimitiveArms`, `src/ir/from-ast.ts`).
- `requireMixedPrimitiveConditionalProof` made the claim twice to compare it with itself: once now.

## Acceptance criteria

- A chain of 60 links compiles like one of 4. The bytes of the 805 comparison programs stay the same.

## Result

Compile time of one program with a chain of objects, 4 cores, 2026-12-25, main 04e4107d3:

| Links | Before | After |
| --- | --- | --- |
| 17 | 5.7 s | 1.1 s |
| 60 | not finished | 1.4 s |
