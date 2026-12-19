---
id: 8145
title: "Prepared IR path: literal Function texts that TypeScript accepts but CreateDynamicFunction rejects (`this` parameter, sloppy `yield 1`)"
status: ready
assignee: ttraenkler/function-ctor
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: s
feasibility: high
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8141, 7487, 8134]
---

# #8145 — Literal `Function` texts TypeScript accepts but the spec rejects

## Problem

Found by the adversarial review of #8141 (pre-existing since #7487). On the Prepared IR path
(`TEST262_COMPILER_PATH=ir`, standalone), these sites compile and create a function instead of throwing a
SyntaxError:

| Site | node | js2wasm (branch `claude/es5-ir-function-constructor`, 2026-12-18) |
| --- | --- | --- |
| `Function("this", "")` | SyntaxError | no throw |
| `Function("", "yield 1")` | SyntaxError | no throw |

Probe: `.tmp/review/probe8145.mts` in the #8141 worktree (both rows `FAIL`: the guarded `throw 1` runs).

Cause: the literal Function mechanism (`src/ir/literal-dynamic-code.ts`) trusts TypeScript's parse of the
assembled declaration. TypeScript accepts a `this` parameter (its type-annotation syntax) and parses `yield 1`
in a non-generator sloppy function without a syntax diagnostic (it reports it only semantically), so neither
`functionTextIsValid` nor `rejectsLiteralFunctionText` sees an error. The same gap may affect eval texts
(`eval("function f(this){}")`).

## Implementation Plan

- Module: `src/frontend/eval/early-errors.ts` (`staticEarlyError`), the shared early-error pass both eval and
  Function texts use, so no Function-only check is added in `literal-dynamic-code.ts`.
- Add two early errors the TypeScript parse does not give:
  - a parameter named `this` (an identifier `this` is a reserved word, §13.1.1 / §12.7.2);
  - `yield` followed by an operand on the same line in non-generator sloppy code: `yield` is then an
    IdentifierReference, and `yield 1` is two expressions without a separator (ASI does not apply).
- Each new rule proves certain rejection, so `sloppyScriptCertainlyThrows` may use it: the site then joins
  `syntaxErrorFunctionSites` and throws at its site.
- Tests: add both rows to `tests/issue-8141-literal-function-pieces.test.ts` (or a new
  `tests/issue-8145-*.test.ts`), plus the eval spellings.
- Measure first: grep the ES5 census for files using either shape and record the yield (date + head) here.
- Quality criterion: the rules live in the one early-error pass, beside its siblings; no duplicate predicate.

## Result

(open)
