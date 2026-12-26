---
id: 9754
title: "Prepared path: variables that only some texts of a direct eval give the function around it"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9734]
related: [9264, 9532]
---

# Optional variables of a direct eval

## Problem

`function f(s) { eval(s); return x; }` reads the `x` of `f` where a text declared one, and the global `x` where none did
or code deleted it (§19.2.1.3). `eval-name-places.ts` knew places only for names that every run of the function has or
that nothing else in it means. For any other name the call had no code and the program ended there. With #9734 on main,
12 staging files of test262 and `eval-code/direct/var-env-{func,var}-init-local-new-delete.js` stop at that.

## Implementation Plan

- **A new place `optional`** (`eval/optional-vars.ts`): the function gets two `var`s for the name, "is it there" and its
  value. The texts are written with the names they have. A second pass over the finished program gives every reference to
  such a name, in the texts and around them, its choice: `x` becomes `(there ? own : x)`, for every form a reference has.
  One place for all forms, instead of one in each writer of texts.
- **`shared/written-over-source.ts`: `overWritten`** composes the edits of the second pass with those of the first, so
  that positions in the source stay known.
- **Evals in texts that declare something** (`nested-eval-texts.ts`) use the same place. A text whose own code has no
  function around the inner eval leaves the names to its caller (`withGivenNames`).
- **The trial run** (`eval/trial/`) puts the variables of a text into the scope of the function, or of a strict text.
- Where a reference has no form (inside a `with` whose object may hold the name), the file is written without optional
  names, as before.
- Quality criterion: no writer of texts knows the forms of references; `eval-name-places.ts` alone decides where a name
  lives, for the evals of the file and for those in texts by the same guards (`namesGivenTo`).

## Result

Measured on 2026-12-26 on main 6ca14d3dcb with this change, with the runner of
`tests/test262-chunk-dynamic.test.ts` on the IR path.

- 14 more files pass: `Function/Function-with-eval`, `eval/exhaustive-fun-normalcaller-direct-normalcode`,
  `expressions/nested-delete-name-in-evalcode`, `extensions/nested-delete-name-in-evalcode`,
  `lexical-environment/var-in-catch-body-annex-b-eval`, `regress/regress-554955-{1,2,3,4,6}`, `regress/regress-643222`,
  `strict/eval-variable-environment` (all `staging/sm/`), and the two `var-env-*-init-local-new-delete.js`.
- Of 3,948 test262 files that name `eval` or `Function`, the written program differs for 31. None of those that passed
  before fails.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
- `tests/issue-9754-optional-eval-variables.test.ts` compares 57 programs with Node.

Also corrected (`analysis/ast-scope.ts`): a parameter's default does not see the declarations of the body.

Left open: a parameter or `var` of the function that an inner eval declares again
(`function f(x) { eval("eval('var x')"); }`), an arrow function in a text that holds an eval, and `with` around the eval
(`block-scoped-functions-annex-b-eval.js`).
