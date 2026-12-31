---
id: 10675
title: Avoid property site caches when every resolved constructor rejects compact storage
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [7983, 8857, 9025, 9045]
assignee: ttraenkler/codex-astra-record-selection
---

## Implementation Plan

A dynamic construction site can opt a whole program into compact records
even if every constructor the compiler inspected was unsuitable. Each
ordinary field read then checks for a record before looking in its table.

Use the existing constructor scan in compact-record-sites.ts. Decide
whether to keep the record allocation plan before appending its factory.
Share the list of eligible layouts with the caller. Preserve the existing
choice where there are no resolved constructors at all. Retain the
minimum width check for programs without a fresh object initializer.

## Acceptance

- Verify that one unresolved allocation beside only rejected constructors
  does not add caches. Check both the unknown-only and mixed cases.
- Compare observable reads and writes with the reference before and after
  changes to fields and prototypes.
- Keep layout and call site selection in one pass. Do not add a new
  instruction walk, runtime check or package-specific condition.
- Compare entire applications across all three outputs from the same IR
  and confirm both answers per process.

## Verification

- Type checking and 135 tests in 11 files passed. The mixed case covers
  a changed own field, deletion and an inherited value.
- In 20 paired runs of a document renderer the warm medians fell from
  315.5 to 306 ms natively, 425.5 to 405 ms with linear memory and 465
  to 448 ms with WasmGC. With training the native median fell from 246.5
  to 243 ms. All four variants were faster in all 20 warm pairs.
- The two control programs produced byte-identical native and WebAssembly
  outputs before and after the change. All 328 processes returned the
  expected answers on both invocations.
