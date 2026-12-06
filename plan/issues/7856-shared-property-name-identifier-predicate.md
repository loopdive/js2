---
id: 7856
title: "ir: one shared 'identifier is a property name, not a binding reference' predicate"
status: ready
assignee: "ttraenkler/T-main-red"
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
task_type: refactor
area: ir
related: [7839]
---

# ir: one shared "identifier is a property name, not a binding reference" predicate

## Problem

`referencesNamed` (`src/ir/dynamic-home-uses.ts`) returns every identifier spelled like a binding, including property
names. Its callers therefore over-refuse. For example, #7839's for-of refuses `for (const x of o.x)` as if the
iterable read the head `x`. The over-refusal never gives a wrong answer, but it costs claims.

The syntactic test "this identifier is a property name, not a binding reference" already exists twice, privately and
in different shapes (main, 2026-12-06):

- `isValueIdentifier`, `src/ir/array-element-inference.ts`: covers property-access names and property-assignment keys,
  keeps shorthand `{x}`, and also excludes declaration names.
- `isNonBindingPropertyName`, `src/ir/dom-capability.ts`: covers property access, assignment, declaration, signature,
  method, accessor, enum member, binding-element `propertyName`, and more.

(`src/ir/closure-captures.ts` answers the same question through the checker symbol, not syntax. It is not a copy and
stays as it is.)

## Implementation Plan

- **Where:** one exported predicate, `isPropertyNameIdentifier(id)`, in `src/ir/dynamic-home-uses.ts` beside
  `referencesNamed`, as the complete form `dom-capability.ts` has.
- **What it removes:**
  - `dom-capability.ts` drops its private copy.
  - `array-element-inference.ts` keeps only its declaration-name arm on top of the shared one.
- **Behaviour:** `referencesNamed` skips property names. Its three callers all gain from that:
  - #7839's `readsHead` in `lowerForOfDynamic`, `src/ir/from-ast.ts`;
  - `empty-object-literal.ts:113`;
  - `wrapper-construction.ts:257`.
  Shorthand `{x}` stays a reference.

**Acceptance — correctness:**
- A row in `tests/issue-7839-prepared-dynamic-for-of.test.ts`: `for (const x of o.x)` iterates like node.
- Existing rows for the three callers are unchanged.
- No pass → not-pass on the Prepared ES5 edition.
- gc byte-diff `--corpus sample` and `scripts/prepared-byte-identity.mts` identical outside programs that gain a claim.

**Acceptance — code quality:** one syntactic predicate, with no private copy left in `src/ir/`.

The yield of the newly claimed units is not measured yet; measure it before claiming any.
