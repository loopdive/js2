---
id: 9265
title: "Function(\"return this;\")() is refused in programs of modules"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: medium
goal: ir-full-coverage
area: ir
language_feature: "dynamic functions, modules"
task_type: feature
---

# #9265: `Function("return this;")()` is refused in programs of modules

## Problem

`Function` with a literal text becomes a script of the program (#7487), in any source since #9132. A program whose entry
is a Module by its goal took no text at all: "dynamic operation Function(…) has no Prepared intrinsic". The reason was
`eval`, whose text is strict code of the module there. A `Function` text is not: it sees only the global scope and is
sloppy, whatever code asks for it.

## Implementation Plan

- `test262-prepared-entry.ts` takes the `function` texts of a Module entry too, and still none of its `eval` texts.
- The analysis gets the names of the Modules, not "every source is one", so a text beside them stays a Script. That
  form exists (#8894, modules that an `import()` names), so the other one goes, with TypeScript's `Force` detection.
- `source-dynamic-contracts.ts`: a program of one Module and such texts owns its global object, as a Script with them
  does. Otherwise a read of a key that the object lacks aborts.
- The early errors of a text are those of a Script (`prepared-pipeline-boundary.ts`).

Acceptance criteria: the files below pass; one way to say which sources are Modules; one condition for "only the entry
and `Function` texts", shared by both goals.

## Result

IR path, standalone, 2026-12-25, against CI's run of main `3c14229844`: 15 more files pass, none is lost among 92 module
and `Function` files. Under `test262/test/language/module-code/`: `eval-rqstd-once.js`, `eval-rqstd-order.js`,
`eval-self-once.js`, `eval-gtbndng-indirect-update.js`, `eval-gtbndng-indirect-update-as.js`, `instn-same-global.js` and
eight `instn-local-bndng-*.js`; and `test262/test/language/expressions/dynamic-import/eval-self-once-module.js`.

A text that is no function (`Function("return import.meta")`) is still refused in a module instead of throwing a
SyntaxError when it runs. Tests: `tests/issue-9265-function-texts-in-modules.test.ts`.
