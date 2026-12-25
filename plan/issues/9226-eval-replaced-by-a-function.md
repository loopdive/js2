---
id: 9226
title: "Prepared path: calls of `eval` where the program assigns the name or a `with` object holds it"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [9026, 9193, 8213]
---

# #9226 — A replaced `eval`

## Problem

Two ES2015 files fail on the Prepared path (measured 2026-12-25 on #9193's branch, 119343bf9f):

- `language/expressions/call/tco-non-eval-global.js`: `eval = f` and then `eval(n - 1)`. The rewrite of eval calls asks
  each callee what it is only where the global object may be written, not where the program assigns the name itself. The
  calls stay, and the realm holds no `eval` property that the assignment could replace.
- `language/expressions/call/tco-non-eval-with.js`: `with (scope) { … eval(n - 1) … }` and `scope.eval = f`. A callee in
  a `with` body is read as a value, but the global functions count as values only where they are not called. So `with (scope) { parseFloat("3"); }` has no lowering either,
  whatever `scope` holds.

## Implementation Plan

- `prepared-inlined-evals.ts`: an assignment of the name `eval` counts as a replacement (`rebindsGlobal`, from the facts
  that `pristineBuiltinGlobal` has). `inline-eval-text.ts` then writes the calls that ask for their callee.
- `global-function-values.ts`: a callee in a `with` body is a value (`isGlobalFunctionValueSite`), and a direct call of
  `eval` there does not keep the realm from having the property. `enclosingWithStatements` moves next to `isInWithBody`.
- Quality criterion: no new form of the written call and no second lowering of a call in a `with` body.

## Result

- Both files pass, 100,000 tail calls deep.
- Where a callee under a `with` turns out to be the realm's own function (`with ({}) { parseFloat("3"); }`, `eval`), the
  program ends at the call: the realm cannot call those through a value yet. Before, such a program was refused.
- Not covered: a local `var eval` in a program that also assigns the global one, and `globalThis.eval = f` or `delete eval` as
  the only change of the name. Such a program is still refused, by a refusal that names the unresolved `eval`.
