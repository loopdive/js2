---
id: 9004
title: "A program with a missing expression compiles and only warns"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: compiler
language_feature: syntax-errors
goal: core-semantics
related: [7761, 6864, 8251, 537]
origin: "Small programs compared with Node, 2026-12-24"
---

# #9004 — A program with a missing expression compiles and only warns

## Problem

`let x = ;` is a syntax error in JavaScript. The compiler prints `warning: Expression expected.`, writes a module and exits
with 0. The module then fails when it runs, with `ReferenceError:  is not defined` (the name is empty).

| Source | Node | `compile()`, `standalone` |
| --- | --- | --- |
| `let x = ;`, `var x = ;`, `const x = ;` | SyntaxError | success, warning |
| `x = ;` | SyntaxError | success, warning |
| `let x = 1 + ;`, `return 1 + ;` | SyntaxError | success, warning |
| `let o = { a: };` | SyntaxError | success, warning |
| `let f = () => ;` | SyntaxError | success, warning |
| `while () {}` | SyntaxError | success, warning |
| `let x = a ? : 1;` | SyntaxError | success, warning |
| `` let t = `${}`; `` | SyntaxError | success, warning |
| `if (`, `f(1, , 2)`, `x.;` | SyntaxError | error, right |

Measured on main `5d460360d`, 2026-12-24. `wasi` and the CLI do the same with `let x = ;`.

## Cause

TypeScript reports all of these as TS1109. That code is tolerated (`src/compiler/import-manifest.ts`) because the parser also
raises it for valid JavaScript (#537). `src/compiler/early-errors/required-syntax.ts` then names single places where an
expression is required: `switch`, `case`, parentheses and those of #7761. The ones above are not among them.

## Implementation Plan

1. Replace the list of places by one rule in `required-syntax.ts`: an expression that the parser invented (zero width,
   `nodeIsParserSynthesizedMissing`) is an error wherever the grammar requires one. The exceptions are few, so list those.
2. Remove the separate checks that the rule covers.
3. Check it against all test262 files that raise TS1109, as #7761 did: no file that Node accepts may get a new error.

## Acceptance criteria

1. Every row is an error with the position of the missing expression, and no module is written.
2. No test262 file that passes today is lost.
3. Quality: fewer checks in `required-syntax.ts` than before.

## Result (2026-12-25)

- One rule in `required-syntax.ts`: a name without width, which the parser puts where the source has nothing, is an error
  with the message `Expression expected`. It replaces the checks for `switch`, `case`, parentheses, `if`, `for`, unary
  operators, `++`/`--`, property access, binary operators and `throw`. One exception is left: `await` as a name in a script.
- The class field rule stood there twice (#9032 and #9035); one is left.
- With `ir: true` a JavaScript program of one file skipped all early errors, and a TypeScript program failed without naming
  them. Both report them now.
- All test262 files were parsed as JavaScript and as TypeScript: the 27 files that must not parse and had no early error
  have one now. The 77 files with an invented name or TS1109 in question gave the same verdicts on the Prepared path before and after
  (71 pass, 6 fail; base `8f11aa5af`).
- Left as it was: a program of several JavaScript files gets no early errors on either path, because one of them can
  belong to a package (`enforceJsEarlyErrors` in `src/index.ts`).
