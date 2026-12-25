---
id: 9563
title: "Prepared path: a trial run finds the texts of eval and Function through parameters, loops and lists"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9075, 9264]
related: [8907, 8958, 9279, 9230]
---

# The texts that reach `eval` and `Function`

## Problem

A standalone program has no parser at run time. A text of `eval` or `Function` therefore has to be in the program
before it runs, and each call compares its argument with the texts it knows. Two modules guessed those texts from the
source: `guessed-texts.ts` for expressions, `known-function-texts.ts` for the calls of a function around `Function`.
Neither followed a parameter through a function value, a loop variable, a `catch` or a method of a list.

In test262 this shows in `staging/`, whose harness functions take code as a parameter
(`testLenientAndStrict(code, a, b)`): 176 files failed for this reason on main `552b9ba5a3` (2026-12-25).

## Implementation Plan

Target structure, in `src/ir/eval/`:

- `trial/` is new: a trial run of the file at compile time. It computes with strings, numbers, lists, objects and
  functions of the source, and everything else is `UNKNOWN`. It records what reaches `eval` and the function
  constructors. One module each for the values, scopes, operators, built-ins, expressions and statements, and one for
  the limits (steps, rounds of a loop, depth of calls, characters).
- `reached-texts.ts` gives the texts per call and replaces both `guessed-texts.ts` and `known-function-texts.ts`, which
  go. What it answers stays a candidate and no proof: the written code still compares.
- `src/frontend/eval/engine-parse.ts` is new: the parser of the engine that runs the compiler, as a second witness for a
  SyntaxError next to TypeScript's diagnostics. It parses and never runs the text.
- `eval-declaration-edits.ts` writes patterns, lists that mix the caller's names with the text's own, and
  `for (var k = 1 in o)`, which it refused before.
- `nested-eval-texts.ts` writes the evals in functions of a text. Such a function keeps answering its own source text.

Acceptance criteria: the 176 files pass as far as no other gap stops them; no file that passed fails; a text that the
trial run did not see still ends the program; no predicate exists twice.

## Result

RESULT_PLACEHOLDER

## Left over

- One call whose texts disagree about a name that other code of the function reads (`regress-554955-*`), and an eval's
  own variable that is deleted in a function: both need a variable that may be there or not.
- `eval` read through an object (`this.eval(s)`, `obj.foo(s)`, `[…].map(eval)`).
- Tables of more than 640 texts or 24,000 characters in one file (`octal-literals.js`, `destructuring-array-default-*`):
  they would take over a minute to compile.
- Texts of millions of characters (`unicode-braced.js`, `regress-610026.js`).
