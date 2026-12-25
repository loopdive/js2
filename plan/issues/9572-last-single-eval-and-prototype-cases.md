---
id: 9572
title: "Prepared path: an eval text that declares `eval`, and Reflect.construct with Function as the new target"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [9007, 9026, 9226]
---

# #9572: an eval text that declares `eval`, and `Function` as a new target

## Problem

Two test262 files that no other issue holds stop on the Prepared path (measured 2026-12-25 on main 52fd9a9e85 with
#9436 and #9532 merged in):

- `language/expressions/call/tco-non-eval-function-dynamic.js`: `eval("var eval = f;")` in a function whose hoisted
  function calls `eval(n - 1)`. The text has no place for its `eval`: the name means the global function before the call
  and the `var` after it.
- `built-ins/Function/is-a-constructor.js`: `Reflect.construct(function () {}, [], Function)` makes an object whose
  prototype is `Function.prototype`, a function. Such a link (#9007) needs the proxy carrier, and the survey that asks
  for it does not see this way to make one.

## Implementation Plan

- `eval-name-places.ts`: one more place, `own-eval`, for the name `eval` in a function: a `var` that starts as the global
  function, which the name means until the text runs. Only where the call is a statement of the function's body, nothing
  deletes the name, and no other string of the script spells it (a text there could declare another `eval`).
- `inline-eval-text.ts` writes that `var` at the start of the function. Its value comes from a function at the script's
  start, so that a replaced global stays replaced; `eval-declaration-edits.ts` sets the `var` to `undefined` when the
  text runs, as §19.2.1.3 creates it. The calls ask for their callee as they do for a replaced global `eval` (#9226).
- `function-prototypes.ts`: `Reflect.construct` with a third argument in a program that uses `Function` as a value
  counts as making such an object.
- Quality criterion: no new form of a written call, and no second survey.

## Result

- Both files pass, the first with test262's own number of tail calls (measured 2026-12-25, `standalone`, IR path).
- `tests/issue-9572-own-eval-and-function-target.test.ts`: 8 programs agree with Node, 6 stop where the name has a meaning that is not
  modelled. The review with fresh context found these six as wrong answers of the first version.
- 175 rows of the earlier `eval` issues (#8134, #8958, #9026, #9071, #9143, #9193, #9221, #9222, #9226) still pass.

## Left out

A text that declares `eval` in a loop, a condition or a parameter, twice, or beside a `delete eval`, stays refused, as before. `Reflect.construct`
with an exotic object such as an array as the target and `Function` as the new target stops, as before.
