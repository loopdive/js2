---
id: 7871
title: "Fold the six remaining hand-written tuple-shape checks onto tupleStructFields"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: codegen
goal: ir-full-coverage
sprint: current
related: [7862, 6651, 1225]
---

# #7871 — One tuple-shape predicate

## Problem

#7862 folded three copies of the "is this struct a compiler tuple (`_0`, `_1`, …)" check into
`tupleStructFields` (`src/codegen/array/tuple-array-carrier.ts`). Its review found six more hand-written copies,
listed at main `a4ad900ac`:

| site | shape |
| --- | --- |
| `src/codegen/spread-arg-list.ts:144` | local `tupleFieldTypes` |
| `src/codegen/statements/destructuring.ts:1206` | inline `isTupleStruct` (`!isVecArray && …`) |
| `src/codegen/statements/for-of-destructuring.ts:600` | inline `_i` check |
| `src/codegen/statements/for-of-destructuring.ts:1365` | inline `_i` check (inner pattern) |
| `src/codegen/statements/nested-declarations.ts:3796` | inline `isTuple` |
| `src/codegen/object-runtime.ts:11330` | inline `positional` |

## Implementation Plan

- Replace each copy with `tupleStructFields(ctx, typeIdx)`, keeping its behaviour:
  - a site that required a non-empty tuple checks `?.length`;
  - a site whose comment explains why it checks field names, such as `object-runtime.ts`'s "differently-shaped carrier"
    guard, keeps that comment at the call.
- `spread-arg-list.ts`'s `tupleFieldTypes` becomes `tupleStructFields(...)?.map((f) => f.type)`, or its callers take
  the fields directly.
- No behaviour change. Proof: gc sample byte-diff and `check:prepared-bytes` A/B identical, and the destructuring,
  for-of and spread test files stay at their main counts.

Acceptance:
- no `` f.name === `_${i}` `` check outside `tuple-array-carrier.ts`;
- byte identity on both corpora.
