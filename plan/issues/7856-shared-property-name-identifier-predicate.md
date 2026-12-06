---
id: 7856
title: "ir: reuse isNonReferenceName for #7839's readsHead and fold its private copies"
status: done
completed: 2026-12-06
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
- **dom-capability.ts:** folded (the first decision kept it, and the review proved that wrong). The copy is exactly
  `isNonReferenceName` without the declared names (`isBindingSiteName`, `src/shared/binding-writes.ts`), plus a
  binding element's key: a declared `document` stays a binding, and `{ document: d }`'s key does not. That set is the
  same one the 13-line copy listed.

## Result (2026-12-06, on main `537776fa`)

- ES5 Prepared census, all 9,029 positive ES5 files with the real harness (`scripts/ir-census/prepared-census.mts`):
  main and `7182ea73` agree on every file, 0 verdicts changed. Pass 5,557, fail 1,239, compile_error 1,776, skip 457.
- `scripts/prepared-byte-identity.mts`: 805 programs, identical (`7182ea73` and `16ee1b6a`).
- gc byte-diff `--corpus sample` (`16ee1b6a`): IDENTICAL, 2,226 binaries, 0 rows differ.
- The `dom-capability.ts` fold (`16ee1b6a`) came after the census. It is the same identifier set by construction (see
  Decisions), and both byte checks ran on it.
- `tests/issue-7839-prepared-dynamic-for-of.test.ts`: 24/24. The new rows are:
  - the `o.x` row, which iterates like node;
  - two TDZ refusals that exercise the filter: a property named like the head listed before a real read of the head,
    and a parameter that shadows the head beside an outer read.

## Review (fresh adversarial review, 2026-12-06)

PASS WITH NITS, no wrong answer. Probes covered shadowing, shorthand, computed keys, `typeof` and destructuring.
- Fixed: the `dom-capability.ts` copy folds exactly (see Decisions); the two refusal rows were added.
- Follow-ups, not this issue's:
  - `isNonReferenceName` repeats `isBindingSiteName`'s declared-name arms.
  - A destructuring default inside a nested function in an iterable (`var { x: y = x } = o`) throws "binding pattern
    is not flat" as an internal error instead of a refusal. It fails before the for-of lowering and is present on main.
  - An Annex B block function redeclaring a `var` array alias was already outside `isValueIdentifier` before this
    change.
