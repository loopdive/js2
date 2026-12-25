---
id: 9378
title: "eval and Function with texts that come through parameters, lists, loops and templates"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [9071, 9075, 9221, 9222, 9306, 9343]
---

# #9378 — texts that reach `eval` and `Function` through the program

## Problem

The largest group of open files in test262's `staging/` calls `eval` or `Function` in a helper: `function check(code) {
eval(code) }` with calls such as `check("1 +")`, `for (let kind of ["var", "let"]) check(kind + " x")`, or
`testLenientAndStrict(code, parsesSuccessfully, parseRaisesException(SyntaxError))`. `guessed-texts.ts` (#9075) knows
constants and the last store into a variable, so these programs abort at the call. Measured with the prepared census on
main with #9164 and #9212 merged, 2026-12-25: 190 of the 500 open files of `staging/`.

Many of these texts are no program at all. The site must throw a SyntaxError for them, and that needs a proof: the
diagnostics of TypeScript were trusted by a short list of codes.

## Implementation Plan

1. **`guessed-texts.ts`** evaluates the argument as far as its expressions show and gives every text it may have. Where the
   source leaves a choice, `choices.ts` goes each way. `file-values.ts` holds what a file shows of its values: the calls
   of a function by its name, the stores into a variable, the elements a loop or a callback gets. It replaces
   `known-function-texts.ts` (#8907), which answered the same question for `Function` with rules of its own.
2. **`expected-texts.ts`** writes the comparisons, for `eval` and for `Function` alike, in place of two copies. All texts
   that throw share one branch. A text no comparison names reaches the built-in as a value and aborts there, as before:
   a wrong guess never runs, and there is no interpreter in the program. A guess that no program can hold, one with
   TypeScript's own syntax, is left out.
3. **SyntaxErrors** (`src/frontend/eval/script.ts`): every parse error of TypeScript is one, but for the seven codes it
   reports in valid JavaScript too, and for a guess the early-error rules of the compiler count, which the rewrite gets as `isValidScript`. `parsesAsScript` names more of the texts
   that TypeScript reads as another program; those stay unproven. That a text is valid (`sloppyScriptCertainlyParses`)
   needs TypeScript's checker as well (`src/shared/typescript-syntax.ts`): its parser accepts type annotations in JavaScript.
4. **Functions**: a text that reads `eval` or `arguments` in a way the program has no place for makes a function with
   the right `length`, `name` and text whose call aborts (`uncallableFunction`).
5. **Literals only sloppy code has** (`octal-literals.ts`): `010` and `"\01"` run with the spelling all code has, in sloppy texts alone.
6. **Early errors nobody reported** (`required-syntax.ts`, `assignment.ts`): `({ m() })`, `({ async a: 0 })`, `var {a}`,
   `for (var a, b in c);`, `'use strict'; 08.5` and every invalid target of a destructuring assignment (`[this] = []`).

Quality: one place each for the comparisons, the throws of invalid texts, the guesses, and the "use strict" prologue, of
which there were three copies. Correctness: `tests/issue-9378-texts-passed-to-eval.test.ts` agrees with Node; no valid Script of test262 is
rejected.

## Result

Prepared census against main 552b9ba5a3, 2026-12-25: 72 more files of `staging/` pass and none stops passing. Of the
2,608 files of test262 that call `eval` or `Function`, the rewrite writes other code in 150; those and the 190 open
staging files were measured in both trees. The rules for a SyntaxError were run over every Script of test262: no valid
one is rejected.

Still open: texts whose functions keep variables of the text, destructuring in a comparison shell, keywords with escapes,
and texts that no expression of the file shows.
