---
id: 9572
title: "Prepared path: an eval text that declares `eval`"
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
related: [9026, 9226]
---

# #9572: an eval text that declares `eval`

## Problem

One test262 file stops on the Prepared path (measured 2026-12-25 on main 52fd9a9e85 with
#9436 and #9532 merged in):

- `language/expressions/call/tco-non-eval-function-dynamic.js`: `eval("var eval = f;")` in a function whose hoisted
  function calls `eval(n - 1)`. The text has no place for its `eval`: the name means the global function before the call
  and the `var` after it.

## Implementation Plan

- `eval-name-places.ts`: one more place, `own-eval`, for the name `eval` in a function: a `var` that starts as the global
  function, which the name means until the text runs. Only where the call is a statement of the function's body, nothing
  deletes the name, and no other string of the script spells it (a text there could declare another `eval`).
- `inline-eval-text.ts` writes that `var` at the start of the function. Its value comes from a function at the script's
  start, so that a replaced global stays replaced; `eval-declaration-edits.ts` sets the `var` to `undefined` when the
  text runs, as §19.2.1.3 creates it. The calls ask for their callee as they do for a replaced global `eval` (#9226).
- Quality criterion: no new form of a written call.

## Result

- The file passes, with test262's own number of tail calls (measured 2026-12-25, `standalone`, IR path).
- `tests/issue-9572-own-eval.test.ts`: 6 programs agree with Node, 6 stop where the name has a meaning that is not
  modelled. The review with fresh context found these six as wrong answers of the first version.
- 175 rows of the earlier `eval` issues (#8134, #8958, #9026, #9071, #9143, #9193, #9221, #9222, #9226) still pass.

## Left out

A text that declares `eval` in a loop, a condition or a parameter, twice, or beside a `delete eval`, stays refused, as before.
