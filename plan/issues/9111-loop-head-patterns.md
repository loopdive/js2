---
id: 9111
title: "Prepared path: patterns and uninitialized names in for-in heads, and patterns that take strings apart"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7964, 8115, 8322, 9046]
---

# #9111 — Loop heads

## Problem

Open ES2015 test262 files (CI run of `570228524`, 2026-12-24) stop because

- a for-in head may only declare a plain name: `for (let [a, b] in o)`, `for (var [x, x] in o)`;
- the right-hand side of a for-in may only read the head's uninitialized name as its first step, never in a closure;
- `for ([] of ["text"])` iterates a string in a program that holds no String iterator.

## Implementation Plan

The for-of head already does all of this. A for-in head stores its key by the same functions:

- `forHeadDeclarationStore` and `forHeadTargetStore` (`from-ast.ts`), split out of `forOfHeadStore`, serve both loops.
  `forInHead` answers such a store, or the loop's own slot, which only the ordinary pipeline uses.
- `bindings/for-head-lexical.ts` (was `for-of-lexical.ts`) answers for both loops which reads name an uninitialized
  binding. `bindings/for-in-lexical.ts`, a second and narrower answer, is deleted.
- `isStoringVarHeadList` (was `isForOfVarHeadList`) also takes the pattern of a for-in `var` head, so its names are
  script or function variables.
- `source-plain-objects.ts` reserves the String iterator where a loop head's array pattern takes a string apart.

Code quality: one implementation per question for both loops, no growth of `from-ast.ts`, no new file.

## Result

Nine more test262 files pass (standalone, `TEST262_COMPILER_PATH=ir`, 2026-12-24, on main `911872249`): seven of
`language/statements/for-in` (`head-let-destructuring`, `scope-head-lex-open`, `scope-head-lex-close`,
`scope-body-lex-open`, `scope-body-lex-close`, `scope-body-var-none`, `head-var-bound-names-dup`) and two of
`language/statements/for-of/dstr` (`array-empty-val-string`, `array-elision-val-string`).

No regression: of 692 loop and destructuring files, none that passes on main fails. The 805 programs of
`scripts/prepared-byte-identity.mts` compile to the same bytes as on that main.

Not covered:

- `for (let in o)` in sloppy mode, whose head is the name `let`: TypeScript parses a declaration of nothing. It is
  refused by name.
- A `var` of a function that shares its name with the `let` of a loop in it (`redeclaration of`), as before.
- An array pattern over the elements of an array variable that holds strings (`for (let [a] of names)`), in a program
  that iterates no other string, as before.
- An object pattern that hides an outer lexical name (`let b; for (let { q: a = b, length: b } in o)`), as before.
- Direct `eval` in such a loop. A loop whose right-hand side is only the uninitialized name used to compile even then,
  because its body never runs; the body is now compiled as well.
