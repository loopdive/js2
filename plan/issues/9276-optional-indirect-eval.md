---
id: 9276
title: "eval?.(…) is refused"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
goal: ir-full-coverage
area: ir
language_feature: "optional chaining, eval"
task_type: feature
---

# #9276: `eval?.(…)` is refused

## Problem

`eval?.("a")` is an indirect eval: only a CallExpression without `?.` can be a direct one (§13.3.6.1). The shape that
finds the calls of the global `eval` left every optional call out, so the program was refused with
"identifier "eval" is not in scope".

## Implementation Plan

- `globalEvalCallee` (`src/eval-call-shape.ts`) answers an optional call as an indirect eval.
- `calleeIsUnshadowedGlobal` no longer asks for the `?.`: whoever knows that the callee is the realm's built-in knows
  that it is not nullish. `Function?.("…")` follows.
- Where the program may replace `eval`, the call is not inlined and stays refused: a nullish `eval` ends the whole chain.
  So does one in a class field, until #9208 gives an indirect text there the script's `this`.
- `isDirectEvalCall` follows the same rule, so the two answers agree.
- `inline-eval-text.ts`: a text that throws a SyntaxError is written as the `(0, eval)` call that it already writes for
  a held `eval`.

Acceptance criteria: the file below passes; no new form of a call.

## Result

`test262/test/language/expressions/optional-chaining/eval-optional-call.js` passes (IR path, standalone, 2026-12-25).
Based on PR 9023. Tests: `tests/issue-9276-optional-indirect-eval.test.ts`.
