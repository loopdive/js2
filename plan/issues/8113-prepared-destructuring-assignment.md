---
id: 8113
title: "Prepared IR path: destructuring assignment and for-of assignment heads over dynamic values"
status: done
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8109, 7928, 7839, 7354]
depends_on: [8109]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-17 (#8113): about +100 lines. The pieces that need from-ast's private lowering live there, next to their
  # siblings: `assignmentTargetReference` beside `lowerIdentifierAssignment` (it reuses `identifierWriteTarget`,
  # `storeIdentifierWrite` and `dynamicMember`), the one host builder both pattern syntaxes share beside
  # `lowerDynamicPattern`, the `=` arm of `lowerBinary`, and `forOfHeadStore`, which takes the head dispatch out of
  # `lowerForOfDynamic`, and the already-lowered dynamic value of `IdentifierWriteValue` (`storeIdentifierWrite` takes
  # no boxing or source fact for it, and refuses an i32 slot). The walk itself and the syntax shapes are in their own
  # modules.
---

# #8113 — destructuring assignment and for-of assignment heads on the Prepared path

## Problem

On the Prepared path an assignment pattern (`[a, , b = 1, ...r] = v`, `({ a, b: o.p } = v)`) reached `lowerBinary` and
refused as `binary operator '=' is capability-deferred`, and a for-of whose head is not a declaration (`for (x of v)`,
`for (o.p of v)`, `for ([a, b] of v)`) refused as `for-of init shape unexpected`. #7928 and #8109 lower binding patterns
and for-of over dynamic values and program iterators (with IteratorClose); assignment patterns are the same walk with
other leaves.

## Implementation Plan

Measured on main 16a125da (2026-12-17), census `prepared-census.mts --harness real --jobs 1`, a 300-file subset of the
ES2015-edition files (seeded random: 110 of `language/expressions/assignment/dstr/`, 110 of
`language/statements/for-of/dstr/` without `let-`/`const-` heads, 45 other `language/statements/for-of/`, 35
`language/statements/for-in/`; 66 are negative syntax tests the census skips): **4 pass**. Refusals: assignment
patterns (`binary operator '=' is capability-deferred`, 79), assignment heads (`for-of init shape unexpected`, 65), a
`var` head at script level (`module-init unit contains a nested var declaration`, 41) and in a function (10).

This slice takes the first two (144 rows); `var` heads are the next slice (see Result).

- **One walk, two syntaxes.** `src/ir/destructuring-pattern-shape.ts` (new, pure) reads a binding pattern and an
  assignment pattern as one `PatternShape` (array: elements with elisions and a rest target; object: properties with
  their keys, and whether a rest is present); only the leaf type differs (`BindingLeaf` / a target expression). The
  walker of `dynamic-binding-pattern.ts` becomes generic over the shape: the same object reads, array steps (realm-array
  walk or #8109's `iterateDynamic`), defaults and rest array serve both. The host's `bind(leaf, value)` becomes
  `reference(leaf)`, which evaluates a target's reference before its value is read (§13.15.5.5-6; a binding's is
  empty) and answers the store; one `lowerTarget` runs reference → value → default → store for every element kind.
- **Targets** (`from-ast.ts`, `assignmentTargetReference`, beside `lowerIdentifierAssignment`): an identifier writes
  through the existing `identifierWriteTarget` / `storeIdentifierWrite` (every binding kind, its refusals by name); a
  member of a dynamic receiver through the existing `dynamicMember` + `dyn.member_set`. Anything else refuses by name.
- **Entry points**: `lowerBinary`'s `=` arm (value: the right side), the statement form (`lowerStatementMutation`),
  and `forOfHeadStore`, which owns the dynamic for-of head dispatch (`let`/`const` as before, an assignment target or
  pattern after each step's value). IteratorClose on an abrupt completion is #8109's `try` around the steps: a
  reference, a default or a store that throws closes; a step that throws does not.
- **Contracts**: the implicit-dynamic-flow refusal (`source-dynamic-contracts.ts`) read TypeScript's contextual types of
  a pattern's targets and of the literal on its right (typed by the pattern), and of an object literal's property name
  linked to a pattern's property; `isTypedByAssignmentPattern` and a property-name exemption remove those false flows.

Acceptance:

- Correctness: `tests/issue-8113-prepared-assignment-patterns.test.ts` agrees with Node: array/object/nested patterns,
  defaults (evaluated only for `undefined`), rest, computed keys, member targets, swaps; for-of assignment heads; the
  order of references, `[[Get]]`s and setters; TypeErrors for a nullish source; IteratorClose at a pattern's end and
  where a store or default throws, none where `next` throws.
- No pass lost on the subset; no ES5 pass lost.
- Code quality: no second pattern walker or iteration path; the two syntaxes differ only in their shape reader and
  their host's `reference`; targets reuse the identifier and dynamic-member write paths.

## Result

Census `prepared-census.mts --harness real`, the 300-file subset above, base main 16a125da vs this branch
(2026-12-17, final branch run `--jobs 1 --timeout-s 240`). Every remaining `fail` row is a run-time abort by name:

| subset | files (non-negative) | base | branch |
| --- | ---: | ---: | ---: |
| `language/expressions/assignment/dstr/` | 86 | 0 | 43 |
| `language/statements/for-of/dstr/` (no `let`/`const` head) | 95 | 0 | 49 |
| other `language/statements/for-of/` | 39 | 1 | 1 |
| `language/statements/for-in/` | 14 | 3 | 3 |
| **total** | **234** | **4** | **96** (+92, 0 lost) |

- **Mutated names**: a function's assignment-pattern targets and for-of head names are writes the mutation pre-pass
  (`collectMutatedLetNames`, Prepared lane only) now sees, so they get a slot; without it a local assigned only by a
  pattern hit the invariant `assignment to non-slot binding`.
- **What a pattern stores**: a pattern element or a for-of step stores a dynamic value lowered before the write
  (`IdentifierWriteValue`'s `dynamic` variant), with no source expression: the store neither boxes it nor reads a
  string-encoding fact. So that the slot can hold it, a pattern or for-of-head write never lets `planI32Slots` promote
  the name to an i32 slot (`writeShapesAreLowerable`), and it carries the dynamic value for the provenance
  (`source-dynamic-provenance.ts` `storeCarries`), which widens a number-initialised local (`var a = 1; [a] = ["x"]`)
  to the carrier as `a = v[0]` already does.
- **ES5 guard**: the 154 files of the 1,200-file sample `/home/user/lanes/s5.txt` whose source spells a pattern-like
  `]=`/`}=`, a for-of, `Symbol` or a generator, or that include `propertyHelper.js`, `compareArray.js`,
  `regExpUtils.js` or `testTypedArray.js`, run on the branch (`--jobs 2 --timeout-s 240`; four `child exited` rows of
  the loaded run rerun alone) against `s5-main.fixed.jsonl`: 111 → 111 pass, 0 pass → not-pass. The whole sample
  (1,200 files, census of this branch before the review fixes) against `w7/s5-base.jsonl` (main 16a125da): 988 → 989
  pass, 0 pass → not-pass; after the review fixes the 155 files above (and the one gained) again: 111 → 112, 0 lost.
- **Byte identity**: `scripts/prepared-byte-identity.mts` over the 805 proving programs, base main 16a125da vs branch:
  no difference.
- Tests: `tests/issue-8113-prepared-assignment-patterns.test.ts` (new, 5 Node-agreement cases, including a loop
  counter and number-initialised locals written by a pattern and a for-of head); #7928, #7953, #7839, #8109 pass. The
  object-rest refusal now reads `object rest element in a dynamic destructuring pattern` (it serves assignment
  patterns too) and is raised before any IR is emitted; the #7928 and #7953 expectations follow the wording.

Still refused, by name (next slices):

- A `var` head: at script level (`module-init unit contains a nested var declaration`, 41 subset rows) and in a
  function (`for-of over a dynamic value with a var head`, 10). Needs the head's names hoisted as the function's or the
  script's vars (`function-hoisting.ts` excludes for-of heads today, `ScriptVarModel` models only for-in heads).
- A write to an undeclared name in sloppy code (`assignment to undeclared identifier`, 28; e.g. the
  `ident-name-prop-name-literal-*` family and `arguments`/`eval` targets): the same refusal as a plain `x = 1`.
- Patterns inside generators (`yield` in a target or default, 17), iterating a primitive (`for-of over a boolean`, …).
