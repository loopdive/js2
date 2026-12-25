---
id: 9348
title: "Prepared path: arguments and eval in the Function texts of strict code, and eval by another name in a text"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7487, 9143, 9259]
---

# #9348 — three more forms of `Function` and `eval` texts

## Problem

With #9259 three ES5 files of test262 stay open whose texts are known:

- `Function("arguments = 42;")` in strict code. The text is sloppy, so it runs as a script of its own, and a function
  of such a script had no arguments object: its `callee` is the function object, which no home holds. The same for
  `Function("return arguments")`. (`12.2.1-17-s.js`)
- `Function("return eval('this')")` in strict code: a script of its own may not hold an `eval`. (`S11.1.1_A4.1.js`)
- `eval("var e = eval; e('x')")`: only the program's own code could call `eval` by another name.
  (`indirect/global-env-rec-eval.js`)

## Implementation Plan

- `arguments-object.ts`: `takesFunctionObject` says which units take their function object as a leading parameter. A class's
  generator and async methods did (#8124, #8364); the declaration of a `Function` text that builds an arguments object
  does too. The trampoline already passes it. One rule for the contract, the lowering and the presentation.
- `function-at-script-start.ts`: where strict code cannot hold the function, `Function` gets the text with its evals
  written, and a mark that gives `toString` the text it had.
- `guarded-eval-call.ts`: a written eval asks what `eval` holds where the program may replace it. `isGuardedCallee` tells
  that question from an eval, so such a text may also be one of a strict program's `Function`.
- `nested-eval-texts.ts`: an eval by a name that the text itself stores `eval` in runs at the script's start, guarded by
  what the name holds. `runInPlace` is the one form a text takes at its call, in the program and in a text.

Acceptance: the three files pass, no file with `eval`, `Function` or `with` is lost. Code quality: no second trampoline
argument, no second form of a written eval.

## Limits

- An indirect eval in a text of a strict program whose meaning differs in strict code stops at run time, as before; so
  does one that declares a name.
- `{ function arguments() {} }` in a function does not replace its `arguments` (Annex B.3.2), in any function. Older gap.
- A `Function` text of strict code whose evals need a name at the script's start is refused as before.

## Result

Measured 2026-12-25 on the IR path, standalone, on top of #9259: of 526 files of test262 with `eval`, a `Function` text
or `with`, 487 pass (484 before), none is lost. The three files above are the new ones.

A review with fresh context ran 147 programs against node. It found that a store by such an eval could miss its
variable in strict code, and that `var` without a name was accepted in a `Function` text (older) and in such an eval.
Both are fixed. A strict program whose `Function` text stores into a global no longer fails to compile where it also
prints an object (older).

The change to `guarded-eval-call.ts` came after the full measurement; the 77 files with a `Function` text ran again after
it: 74 pass, none is lost.

Tests: `tests/issue-9348-function-texts-of-strict-code.test.ts`.
