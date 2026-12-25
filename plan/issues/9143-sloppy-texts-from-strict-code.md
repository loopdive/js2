---
id: 9143
title: "Prepared path: sloppy eval and Function texts of strict code that write global names"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9075]
related: [9026, 9097]
---

# Sloppy `eval` and `Function` texts of strict code

## Problem

`"use strict"; Function("zq = 42")(); zq` is 42: the text is sloppy code of its own, so its store makes a property of the
global object. The Prepared path refused such a text because it writes a name that it does not declare. It also refused an
indirect eval in strict code whose sloppy text means something else as strict code (`(0, eval)("eval = 42")`). The ES5
files of `language/statements/variable`, `eval-code` and `built-ins/Function` that have these forms still failed with #9075.

## Implementation Plan

- `function-text-scope.ts` (new, out of `literal-dynamic-code.ts`): what a `Function` text may do outside its own
  function. It may store into a name that no declaration of the script binds, and into `eval`; the store goes to the
  global object like the script's own implicit globals.
- `script-var-properties.ts`: the implicit globals of a dynamic function's text count as the script's do.
- `sloppy-function-call.ts` (new): an indirect eval's sloppy text in strict code becomes a call of a function that the
  built-in `Function` makes of it at the script's start, before code can replace `Function`. It is the third way
  `inlined-text.ts` runs a text, after the same checks and declaration steps as the other two. `arguments = v` is
  written `this.arguments = v` where nothing tells the two apart; any other use of the global `arguments` is refused.
- `prepared-inlined-evals.ts`: a plain store into `eval` is one that may replace it, in the script or a text of it.
- `written-over-source.ts`: what is inserted at a place comes before what replaces the text there.

Quality criterion: no second copy of the steps that place names and write declarations, no predicate that
`binding-writes.ts`, `ast-scope.ts` or `named-evaluation.ts` has already, and `literal-dynamic-code.ts` gets shorter.

## Review

A review with fresh context ran about 290 programs against Node and found five wrong answers of the new form (a shadowed
or replaced `Function`, another binding of `arguments`, the name of a function stored there, and two in `toString`) and
one that main has (a sloppy program that replaces `eval`). All are corrected or refused, each with a test. Its notes on
structure led to the shared steps in `inlined-text.ts` and to `function-text-scope.ts`.

## Result

2026-12-24, IR path, standalone, against CI's run on main `cbb0964c`: 846 test262 files (all that name `eval`, `Function`
or `arguments` in the directories above, and the 64 ES5 files that were still open) on this branch before its last merge
with main. 350 that failed pass, which includes the wins of #9075, and none that passed is lost. 748 of the 846 pass.

## Left out

- A `Function` text that writes a name the script declares (`var zq; Function("zq = 1")`) stays refused.
- A text that reads the global `arguments`, and a sloppy function that assigns its own `arguments` object.
- `(0, eval)("this.z = 1"); z` in strict code: `z` is no known name of the script.
- Stops at run time: `for (var arguments in o)`, `function arguments() {}`, and an `eval` or `Function` inside the text.
