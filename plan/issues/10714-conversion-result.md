---
id: 10714
title: Keep object results recognizable when converting an array length
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8758, 10050]
assignee: ttraenkler/codex-astra-conversion-result
---

## Implementation Plan

A conversion function can return a fresh object. Its caller in ArraySetLength
needs to distinguish that result from a primitive, even if the source never
reads a single property of the object. Preserve the ordinary representation
where this distinction is observable. Cover both conversion attempts, their
order and a failed conversion.

## Result

Conversion methods can return objects whose only observer is the primitive
conversion itself. The representation check now includes these results
without traversing their fields or scheduling another conversion. Both
array and class selection use the same check. The regression exercises
an object returned from each of the two methods and checks their order.

## Verification

The permanent reproduction in tests/issue-8758-array-length-object.test.ts
checks the order of both conversions and the exception when both fail.
The operator case in tests/issue-10199-operators-on-instances.test.ts
continues to keep the instance in its compact representation. Compiling
the full parser example produced identical files on all three targets.
