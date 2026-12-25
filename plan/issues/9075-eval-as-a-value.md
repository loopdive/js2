---
id: 9075
title: "Prepared path: eval called through a value, computed texts of eval and Function, scripts of the host"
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
depends_on: [9071, 8679]
related: [8958, 8762]
---

# `eval` as a value, and texts that are no literal

## Problem

After #9071, 156 of the 8,987 ES5 files still fail on the Prepared path (measured 2026-12-24 on main `cbb0964c` plus
#8958, #8995, #9035, #9071). About half call `eval` or `Function` in a form no rewrite takes: through a variable
(`var e = eval; e("…")`), with an argument that is no string constant, through `Function.call`, or as a further script of
the host (`$262.evalScript("…")`).

## Implementation Plan

One rewrite of the source stays the only mechanism (`withInlinedEvals`). Each form becomes a form it has.

- `eval-value-calls.ts`: which names hold the realm's `eval`; a call of one is an indirect eval. `Function.call(x, …)`
  is `Function(…)` after `x`.
- `strict-eval-text.ts`: a sloppy text run from strict code is written there only where both modes mean the same.
- `nested-eval-texts.ts`: the literal evals inside a text.
- `guessed-texts.ts`: the texts an argument may have, from constants, `+`, and the last values given to a variable.
- `converted-function-call.ts`: `Function(args)` converts its arguments in order, compares the text with the known ones and
  runs the matching function. A text that is not known aborts at the call, as before.
- `text-at-call.ts`: what a text and its names mean at the place of a call, taken out of `inline-eval-text.ts`.
- `global-names-by-key.ts`: built-ins read as members of a script's `this`, or through a variable that holds it, are stored
  on the global object. Its functions of a string (`decodeURI`, `escape`) are held globals like its constructors.
- `script-var-properties.ts`: an assignment to `eval` or `parseInt` writes the global object's property.

Quality: one module per form, none knows another form; the rewrite's facts are one record. The duplicate checks of what a
direct and an indirect call may hold are one type (`EvalTextSite`).

## Result

Measured 2026-12-24 on the Prepared path, standalone, against CI's run on main `cbb0964c`:

- ES5, 8,987 files: 66 fail, 156 did with #9071. None of the passing ones is lost.
- Control: of the 3,086 files that name `eval` or `Function` code, 3,076 ran. 869 newly pass with the pieces up to this one, 94
  more than with #9071. Two `Function` files were lost (`S15.3.2.1_A3_T5`, `_T11`, a `void 0` argument beside a
  variable); both pass again after the fix, run on their own.
- A program whose inlined texts do not compile is compiled with its texts where they were, so a text that never runs
  refuses nothing.

## Left out

- A text only known at run time needs an interpreter; it aborts at the call.
- `Function("return this.x")` before a `var x` of the script exists.
- A further `eval` inside an argument of an `eval` call.

## Review

A review with fresh context compared programs with Node and found nine wrong answers. All are corrected, or the form is
refused by name: the source text of a function that a rewritten text makes, among others. The rewrite was split into one
module per form. Kept: `functionLeavingItsScope` stays in `literal-dynamic-code.ts` beside the parse it shares.

Found by a wider run afterwards and corrected: a name of the global functions that a script declares itself
(`let parseInt`) read the library's function inside a function.
