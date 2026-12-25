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
   of a function by its name, the stores into a variable, the elements a loop or a callback gets.
2. **`expected-texts.ts`** writes the comparisons, for `eval` and for `Function` alike, in place of two copies. All texts
   that throw share one branch. A text no comparison names reaches the built-in as a value and aborts there, as before:
   a wrong guess costs nothing and there is no interpreter in the program.
3. **SyntaxErrors** (`src/frontend/eval/script.ts`): every parse error of TypeScript is one, but for the eight codes it
   reports in valid JavaScript too, and the early-error rules of the compiler count. `parsesAsScript` names more of the texts
   that TypeScript reads as another program; those stay unproven.
4. **Functions**: a text that reads `eval` or `arguments` in a way the program has no place for makes a function with
   the right `length`, `name` and text whose call aborts (`uncallableFunction`).
5. **Literals only sloppy code has** (`octal-literals.ts`): `010` and `"\01"` run with the spelling all code has.
6. **Early errors nobody reported** (`required-syntax.ts`, `assignment.ts`): `var;`, `({ m() })`, `({ async a: 0 })` and
   `[a + b] = []`.

Quality: one place each for the comparisons, the captured built-ins and the "use strict" prologue, of which there were
three copies. Correctness: `tests/issue-9378-texts-passed-to-eval.test.ts` agrees with Node; no valid Script of test262 is
rejected.

## Result

RESULT
