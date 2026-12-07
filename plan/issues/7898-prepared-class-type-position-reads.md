---
id: 7898
title: "Prepared class-value rules count type-position names as class reads, refusing programs that use a class only as a type (#7905 regression)"
status: done
completed: 2026-12-07
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-07
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [7840]
related: [7853, 7443, 3527, 7929, 7899]
---

# #7898 — Type-position names are not class reads

## Problem

L7704 reported that on main `c25effc6`, `tests/issue-3527-prepared-async-any-carrier.test.ts` fails 10 tests and
`tests/issue-3527-prepared-promise-parameter.test.ts` fails 3, although #7853 is marked done.

Measured on main `59eff478` with `JS2WASM_EVAL_ENGINE=interpreter`:
- **9 failures predate #7853's measurement base `3751db78`:** 8 in the carrier file and 1 in the promise-parameter
  file. They are the #7380 validator's "retains a dynamic type after legalization" error on the host async
  dynamic-carrier lane. #7853 hands that lane to #7443, so "done" is not stale for #7853's claim.
- **4 failures are new:** promise-parameter "user class named Promise" and "alias to user class", and carrier N05 and
  N06. `git bisect --first-parent 3751db78..59eff478` names #7905 (`f9d334ba`, #7840 step 1).

**Cause.** `classValueRefusal` (`src/ir/prepared-class-refusals.ts`) collects a class's binding reads with
`symbolReads`. That counts every identifier resolving to the class symbol, including those in type positions:
`type P = C`, a parameter annotation `(c: C)`, and `Promise<number>` naming a user class `Promise`. With a "read", the
class is refused, and the whole program with it, at select: "class C is a value only where functions are objects".
Measured with minimal programs:

| program | `3751db78` | main `59eff478` |
|---|---|---|
| class used only in `type P = C` | prepared | refused at select |
| class used only as a parameter type | refused at build (the parameter's type) | refused at select (the class) |
| an unused class, or one with only a field | prepared | prepared |

So a program that uses a class only as a type lost Prepared coverage. The 3527 rows assert the build-stage parameter
refusal, which the select-stage class refusal now hides.

## Implementation Plan

- **Module:** `src/ir/prepared-class-refusals.ts`. `symbolReads` skips an identifier in a type position.
- **Reuse, no duplicate:** the predicate exists as `isTypePosition` in `src/ir/closure-signature-flow.ts`. It moves,
  unchanged, to `src/shared/binding-writes.ts` beside `isNonReferenceName`, and both callers import it from there.
  - It treats a type-level `typeof C` as a type position (it is erased).
  - It does not treat a heritage `extends` / `implements` expression as one, which stays conservative.
- **Overlap:** #7929 (L7711, #7844 B) edits the same `symbolReads` condition and doc comment. This change adds one line
  to the condition and leaves the doc comment alone, so the two merge cleanly in either order.
- **Tests:** `tests/issue-7898.test.ts`, on the host and standalone policies.
  - A type alias, a type-level `typeof` and an interface member's type prepare.
  - A parameter typed with the class reaches its own build-stage type refusal.
  - `new C()` and a run-time `typeof C` still refuse as class reads.

Acceptance:
- The new rows fail on main.
- The 4 regressed 3527 rows pass, and the other 9 are unchanged (#7443).
- gc and prepared bytes are identical, except programs that use a class only as a type.

Code quality: one added line in the rule, and a moved helper. No new predicate.

## Result

Done as planned.

- **New test:** `tests/issue-7898.test.ts` passes 12/12. With main's three source files, 8 rows fail; only the 4
  "still a read" controls pass.
- **3527 files:** 9 failures remain, the same set as at `3751db78`. They are #7443's.
- **Class tests:** `issue-7840-prepared-class-values`, `issue-7446`, `issue-7488` and the closure-signature test pass.
  `issue-4584-standalone-prepared-class-cutover` "keeps the WasmGC host lane on its established class walker" fails on
  this branch, on main and at `3751db78` alike. It predates #7905 and is unrelated.

**Review of PR #7935 (`45d00680`): REQUEST-CHANGES**, two Mediums and three Lows:
- **M1, orphaned doc comment:** `isTypePosition` was inserted between `isCommaExpression` and its doc comment. Fixed.
- **M2, near-duplicate predicates:** `isValueReference` (`intrinsic-prototype-writes.ts`) and
  `isTypeOnlyDomSurfaceSyntax` (`dom-capability.ts`). Filed as #7899, because folding them changes those callers and
  needs its own measurement.
- **L3, placement:** kept beside its sibling `isNonReferenceName`.
- **L4, conservative false reads remain:** `implements C`, `interface I extends C`, a computed key in a type literal.
  These are sound; #7899's probe set covers them.
- **L5, test breadth:** added rows on both policies. An `as` cast, a `satisfies` check, a type argument and a type
  predicate are no longer refused as class reads; each prepares or reaches its own build-stage type refusal.

