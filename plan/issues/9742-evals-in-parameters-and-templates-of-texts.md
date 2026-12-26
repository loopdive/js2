---
id: 9742
title: "Evals in parameters, reads of later parameters, and templates in texts run as code"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: eval, default-parameters, tagged-template
goal: spec-completeness
related: [8958, 9071, 9221, 9571, 9572, 9628]
# 2026-12-26: the two entries of from-ast bind the parameters; what they need is planned in parameter-entry-bindings.ts.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #9742: evals in parameters, reads of later parameters, and templates in texts run as code

## Problem

Ten of the 239 test262 files that still failed on main ad4eeb672 (CI's status report of 2026-12-26 07:21 UTC), measured
again on main 22cf5e6fa3 with `TEST262_COMPILER_PATH=ir`:

| Files | Cause |
|---|---|
| `function-code/eval-param-env-with-*` (2) | an eval in a parameter's pattern before the first default |
| `eval-code/direct/arrow-fn-body-cntns-arguments-*` (3) | the body binds the name that the eval in a parameter declares |
| `eval-code/direct/arrow-fn-a-following-parameter-*` (1) | a closure in a parameter names a later parameter |
| `tagged-template/cache-*-new-function` (2) | a tagged template in a text of `Function` is refused |
| `tagged-template/cache-eval-inner-function` (1) | each run of an eval's text needs template objects of its own: a **wrong answer** |
| `Iterator/zip/options-padding` (1) | the library reads `Symbol.iterator` of a String object by a computed key |

## Implementation Plan

- **Evals in parameters** (`src/ir/eval/parameter-eval-vars.ts`). The bindings of the text's `var`s stand in front of the
  first parameter that runs code, no longer of the first default. A pattern before the first default counts for the
  function's `length`, so a name takes its place in the list: `({ [K]: a })` becomes
  `(p, ...{ ran, own, p: { [K]: a } = p })`. A name that the body binds too gets the bindings as well.
- **Reads of later parameters** (`src/ir/functions/parameter-entry-bindings.ts`). A named parameter that the list reads
  before its binding, in a closure or not, lives in a checked cell of `entry-lexical-cells.ts`, as a `let` read in its TDZ
  does. This replaces a refusal of the whole program. Still refused: such a read of a pattern's name, and of a
  parameter that something writes.
- **Templates of a run** (`src/ir/eval/templates-of-run.ts`, new). A text that may run more than once, and every text of
  `Function`, calls the tag with an object that a `let` of the run holds. A text that runs once keeps its templates.
- **String objects.** A realm with String objects holds their iterator where the program names `Symbol.iterator` and reads
  a member by a computed key.

**Quality.** No second TDZ mechanism and no second way to mark a function's own text: `ownTextMark` stands next to
`textMark`, and the search for a write by name is one helper.

**Acceptance.** The ten files pass, their neighbours keep their verdicts, and the 805 programs of
`scripts/prepared-byte-identity.mts` compile to the same bytes.

## Limits

- A method or accessor with a computed or quoted name keeps the tagged templates of a text that runs more than once: it has
  no place for the text that its `toString` answers. Its templates are shared by the runs, as before.
- In strict code, a function of a `Function` text that reads a function of the script is still refused.

- Still refused, as before: an eval before a rest parameter with a pattern's default, two evals of one list that declare
  the same name, and a read before its binding of a parameter that something writes.

## Result

Measured 2026-12-26 on this branch with main 21ceba4b19 merged, `TEST262_COMPILER_PATH=ir`, engine `interpreter`:

- The ten files pass. Of 478 files in all (every `eval-code/direct` and `eval-param*` file, `tagged-template`,
  `Iterator/zip/options*`, a sample of default parameters and of indirect evals) 475 pass. The other three:
  `var-env-{var,func}-init-local-new-delete` (another branch has them) and `indirect/global-env-rec-with`, which fails on
  main in the same way.
- `scripts/prepared-byte-identity.mts`: all 805 programs compile to the same bytes as on main.
- `tests/issue-9742-evals-in-parameters.test.ts`: 41 programs agree with Node.
- A review with fresh context found two programs that no longer compiled (a tagged template in an arrow function or method
  of a text that runs again; an untagged template in a strict `Function` text) and a wrong answer that main has too (an
  eval in a class field shares its template objects between instances). All three are fixed and tested.
- The 192 root test files that name `eval` or `Function` texts and the whole-program path, each compared with main: the
  same rows fail on both, but for three rows that expected a refusal this issue removes. They now expect the answer
  (issues 9123 and 9221) or use another body that does not lower (issue 7487).
