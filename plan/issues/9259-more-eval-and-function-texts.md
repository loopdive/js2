---
id: 9259
title: "Prepared path: more eval and Function texts run where they stand"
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
related: [7354, 9003, 9143, 9229]
---

# #9259 — more `eval` and `Function` texts

## Problem

About 17 ES5 files of test262 stay open on the IR path with the block functions (PR 9003) and the texts of strict code
(#9143, PR 9023) in place. Each needs one more form of a text that is known while compiling, or a place for a name:

- `eval("/" + x + "/")`, `eval("//" + x + …)` and `eval("/*" + x + "*/")`: only a part of the text is known;
- a text that is no program (`'use strict'; var arguments;`), where the eval goes by another name or stands in a text;
- a `var` or function an eval declares where the code before it already reads the name;
- an eval inside `with`; a `Function` text that uses its arguments object;
- a function an eval declares in a `catch` whose parameter has its name (B.3.4).

## Implementation Plan

- `partly-known-text.ts` (new) answers what a text of known quotes around an unknown part runs: `new RegExp(x)`, or a
  comment. `inline-eval-text.ts` asks it before it gives up.
- `eval-name-places.ts` stays the one module that decides where a declared name lives. Two more places: `late` (a `let`
  before the statement, unresolvable until the eval has run) and `hidden` (a property of the global object that a catch
  parameter hides at the call). `eval-declaration-edits.ts` writes the store.
- An invalid text becomes one call that throws (`INVALID_TEXT`), at each site that knows the text.
- `guarded-eval-call.ts`, `text-at-call.ts`: an eval in `with` runs in place where the callee is proven to be `eval`; an
  indirect one runs at the start of the script, where no `with` object is in scope.

Acceptance: the files pass in both modes, no file with `eval`, `Function` or `with` is lost. Code quality: one module per
question, no second parse or walk, no form that is recognized by the name of a test.

## Limits

These end at the run-time abort or refuse by name, as before:

- a late name that a function made before the eval reads, that the eval's own statement reads, or that is also a global;
- a nested text that is no program, where `super`, `new.target` or a private name may make it one;
- an eval in `with` whose object holds its own `eval`; an indirect eval by another name in `with`;
- a text in a `catch` that both declares a function and stores into the parameter.

`catch ([x]) { eval("var x") }` runs: B.3.4 exempts the scope of every catch clause. V8 throws a SyntaxError.

## Result

Measured 2026-12-25 on the IR path, standalone, on top of #9143 (PR 9023): of 526 files of test262 with `eval`, a
`Function` text or `with`, 484 pass. Of the 42 others none passes on the base.

An independent review ran 133 small programs against node. It found eight kinds of wrong answers, two of them right on
the base; all are fixed or refused now, with tests: an inherited global read before the eval, the text of the
ReferenceError, reads in the statement of the eval, two evals in one statement, nested texts with `new.target` or
`super`, a `RegExp` of a `with` object, and a local called `eval`.

`INVALID_TEXT` repeats `INVALID_SCRIPT` of `further-script.ts`, which PR 9076 changes at the same time; fold them once
both are on main.

Tests: `tests/issue-9259-more-eval-texts.test.ts`.
