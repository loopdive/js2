---
id: 7911
title: "Fold the two legacy hand-rolled value-reference checks onto isValueReference / isTypePosition"
status: backlog
created: 2026-12-07
updated: 2026-12-07
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: codegen
goal: ir-full-coverage
horizon: s
assignee: ttraenkler/T-main-red
blocked_by: "legacy direct-AST freeze (plan/method/ir-only-development-freeze.md): no change to legacy codegen without a reviewed exception"
related: [7899, 7898]
origin: "2026-12-07 #7899 fresh review, finding 5"
---

# #7911 — two legacy copies of "is this identifier a value reference?"

## Problem

#7899 made `isTypePosition` (`src/shared/binding-writes.ts`) the one type-position predicate, and
`isValueReference` (`src/shared/intrinsic-prototype-writes.ts`) asks it. Two hand-rolled copies of the value-reference
question remain in legacy codegen:

- `isValueReference` in `src/codegen/helpers/host-intl-classes.ts` (line 145 at #7899's base cf7255e6). It checks
  `QualifiedName`, `TypeReference` and `TypeQuery` parents itself, so a name nested deeper in a type, or in a type-only
  heritage clause, a type parameter or a type-only import, is not recognised as a type.
- The local `isValueReference` closure in `src/codegen/closures.ts` (line 491 at cf7255e6). It enumerates declaration
  names and has no type-position test of its own.

Both answer the question #7899 settled, by their own rules.

## Implementation Plan (not started; needs a freeze exception)

- Replace both with the shared `isValueReference` from `src/shared/intrinsic-prototype-writes.ts`, or with
  `isTypePosition` plus their own declaration-name rules where those differ. Check first whether they differ: run
  #7899's probe set (`tests/issue-7899-type-position.test.ts` cases) through each copy and the shared helper, and record
  the disagreements as #7899 did.
- A disagreement is either a bug in the copy, fixed by the fold, or an intended difference, which becomes a named
  parameter of the shared helper, not a third copy.
- Acceptance:
  - no hand-rolled value-reference check left in `src/codegen/`;
  - gc and prepared byte identity IDENTICAL, or every changed program listed;
  - the callers' tests green.
