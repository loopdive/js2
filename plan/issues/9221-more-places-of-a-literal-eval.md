---
id: 9221
title: "Prepared path: a literal eval in a parameter's default, a class field, a with head, with spread arguments and through a parameter"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9143]
related: [9026, 9075]
---

# More places of a literal `eval`

## Problem

A run on 2026-12-25 of the 675 test262 files up to ES2026 that failed in CI's run on main `3c14229844` and name `eval` or
`Function` (or are ES5), with the branches of #9007, #9026 and #9143 merged except #9007 and #9097: 476 pass. Of the rest,
92 need a second realm. These forms of a known text still had no lowering:

- `function f(a = eval("var x = 1")) {}` where code outside the text reads `x` (12 files, and 16 without an edition tag);
- `(0, eval)("arguments")` in a class field (5), and `run(text)` where `run` is a parameter that holds `eval` (7);
- `with (eval("…"), o)`, `eval("…", ...rest)`, `eval(...none, "…")`, a text that starts with `#!` in strict code, and a
  text whose regular expression is invalid (6).

## Implementation Plan

- `parameter-eval-vars.ts` (new): the `var`s of an eval in a default live around the parameters (§10.2.11 step 20) and
  exist only once the eval ran. Each gets a binding in front of the parameters from the first default on, in a rest
  pattern that keeps `length`, `arguments` and the order of the defaults, and a flag. A read outside the text chooses.
  The text gets the bindings' names and then goes through the same steps as every other text (`inlined-text.ts`).
- `eval-value-calls.ts`: a parameter that a call may pass `eval` to counts as a name that holds it; the call still
  compares its callee when it runs.
- `text-at-call.ts`: a class field's initializer has a `this` of its own and no `arguments`.
- `inline-eval-text.ts`: arguments that are not one constant text are evaluated as an array, whose first element is
  compared with the constant among them.
- `script.ts`: `#!` stays a comment after the directive that stands for the caller's strictness; an invalid regular
  expression is an early error of the text. The test for it moves from the compiler's early errors to `regexp-static.ts`.
- `var-declaration-lists.ts`: the head of a `with` is not under its object.

Quality criterion: no second way to run a text or to place its names; one predicate for each question above.

## Result

- Review with 250 programs against Node found four kinds of wrong answers in parameter defaults (a text from outside the
  function, the names a function shows, an element on a prototype). Those programs abort now, and the same mistake for an
  eval in a function's body (`eval("var x = 1"); eval(s)`), which was there before, too.
- test262 on the IR path, 2026-12-25, `standalone`: 30 of the 80 remaining files of the run above that this can reach pass
  now. 702 control files that name `eval` or `Function` and pass in CI all still pass.
- After the corrections of the review, all 926 files that had passed passed again.

## Left out

- A default's eval whose `var` other code stores into, reads with `typeof` or deletes, one whose text
  has a function or a class (its `toString` or `name` would show the binding's name), a list of parameters with a plain
  `...rest`, a type or a hole, a function that also runs a text the source does not spell there, and a file that may
  give `Array.prototype` an element: the function aborts when it is called, as before.
- `eval(...texts)` where no text is spelled in the call.
