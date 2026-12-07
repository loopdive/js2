---
id: 7899
title: "Fold the near-duplicate type-position predicates onto `isTypePosition` (shared/binding-writes.ts)"
status: ready
created: 2026-12-07
updated: 2026-12-07
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [7898]
related: [7898]
---

# #7899 — One type-position predicate

## Problem

#7898 moved `isTypePosition` to `src/shared/binding-writes.ts` and reused it from `prepared-class-refusals.ts` and
`closure-signature-flow.ts`. Its review of PR #7935 (finding M2) found two more predicates asking nearly the same
question, which the IR code-quality rule ("leave it better") wants folded in:

- **`isValueReference`** (`src/shared/intrinsic-prototype-writes.ts`) checks only the direct parent
  (`ts.isTypeNode(parent)`). It misses a name nested deeper in a type, such as a qualified name or a type argument.
- **`isTypeOnlyDomSurfaceSyntax`** (`src/ir/dom-capability.ts`) uses `ts.isPartOfTypeNode`, plus its own type-query
  and declaration-name checks.

## Implementation Plan

1. **Measure first.** Compare each predicate with `isTypePosition` on a shared probe set:
   - annotations, aliases and interface bodies;
   - type-level `typeof`, type arguments, `as` / `satisfies`, predicates;
   - heritage `extends` / `implements`, and computed keys in type literals;
   - qualified names.

   Record where they disagree.
2. **Fold.** Where a disagreement is a bug, replace the local check with `isTypePosition`. Where it is intended, give
   `isTypePosition` a named option, not a second predicate. Example: DOM capability treats a type-only import as type
   syntax.
3. **Constraint.** Each caller's behaviour changes only where the probe set shows a bug. gc output stays byte-identical
   unless a fixed bug changes it, and the PR lists those programs.

Acceptance: one type-position predicate in `src/`; the probe table is in this issue; the callers' tests stay green.
