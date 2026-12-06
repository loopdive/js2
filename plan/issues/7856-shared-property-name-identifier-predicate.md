---
id: 7856
title: "ir: reuse isNonReferenceName for #7839's readsHead and fold its private copies"
status: in-progress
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
# 2026-12-06: src/ir/from-ast.ts +1, the `isNonReferenceName` name in its existing `binding-writes` import, which
# prettier wraps one name per line. The readsHead filter itself replaces a line in place.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# ir: reuse isNonReferenceName for #7839's readsHead and fold its private copies

## Problem

`referencesNamed` (`src/ir/dynamic-home-uses.ts`) returns every identifier spelled like a binding, including property
names. #7839's `readsHead` (`lowerForOfDynamic`, `src/ir/from-ast.ts`) therefore refuses `for (const x of o.x)` as
if the iterable read the head `x`. The over-refusal never gives a wrong answer, but it costs claims.

The shared predicate already exists: `isNonReferenceName` (`src/shared/binding-writes.ts`, 20 uses on main
2026-12-06; found by RV on #7902). Two private predicates answer nearly the same question (main, 2026-12-06):

- `isValueIdentifier`, `src/ir/array-element-inference.ts:601` (one use, :246): excludes property-access names,
  property-assignment keys and var/parameter/function declaration names; keeps shorthand `{x}`. That is
  `!isNonReferenceName` minus the method, class, accessor, signature, binding-element-name, enum and label arms, all of
  which name no value either.
- `isNonBindingPropertyName`, `src/ir/dom-capability.ts:213` (one use, :259): member names, qualified-name right
  sides and labels like `isNonReferenceName`, but it differs in two places:
  - it treats a binding element's key (`var { document: d } = o`) as no reference, which `isNonReferenceName` counts
    as one;
  - it keeps declaration names (`declare const document: any`) as references, which `isNonReferenceName` drops. The
    surrounding comment needs that declaration to keep the DOM authority demand.

(`src/ir/closure-captures.ts` answers through the checker symbol, not syntax. It is not a copy.)

## Implementation Plan (re-scoped by the lead 2026-12-06: reuse, no new predicate)

Start after #7902 lands, branching from main.

- **readsHead:** filter `referencesNamed(name, stmt.expression)` through `!isNonReferenceName`. `referencesNamed`
  itself is unchanged, so its two other callers (`empty-object-literal.ts`, `wrapper-construction.ts`) keep their
  behaviour.
- **array-element-inference.ts:** replace `isValueIdentifier` with `!isNonReferenceName`. Its extra exclusions name no
  value, so the analysis can only gain uses it never had wrongly. Confirm with both byte checks; any byte change is
  explained or the fold is dropped.
- **dom-capability.ts:** fold only if the two differences above are proven harmless. Otherwise keep the copy, with a
  one-line comment naming the two differences from `isNonReferenceName`, and record the decision here.

**Acceptance — correctness:**
- A row in `tests/issue-7839-prepared-dynamic-for-of.test.ts`: `for (const x of o.x)` iterates like node.
- The existing for-of TDZ rows still refuse.
- No pass → not-pass on the Prepared ES5 edition.
- gc byte-diff `--corpus sample` and `scripts/prepared-byte-identity.mts` identical outside programs that gain a claim.
- Node 25.9.0.

**Acceptance — code quality:** no new predicate. Every private copy left in `src/ir/` is either folded or carries the
reason it differs.

The yield is not measured yet; measure it before claiming any.

## Decisions while implementing (2026-12-06)

- **array-element-inference.ts:** `isValueIdentifier` keeps one arm on top of `!isNonReferenceName`: a
  destructured name (`var [a] = x`). `isNonReferenceName` drops a binding element's name because it names no value
  to read, but here a redeclaring `var [a] = …` writes the alias group's binding, and the old predicate counted that
  as a use, so the group escaped. Dropping it would lose that conservative escape. The other extra exclusions are all
  harmless here: method, class and function-expression names, labels, enum members, qualified names and imports. None
  of them reads or writes a function-local alias.
- **dom-capability.ts:** kept, with a comment naming why it differs. `isPossiblyDocumentValueBindingOrReference`
  needs a declared `document` to stay a binding, and `isNonReferenceName` drops declarations. The two cannot fold
  without inverting that check.
