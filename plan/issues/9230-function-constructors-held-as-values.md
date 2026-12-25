---
id: 9230
title: "Prepared path: GeneratorFunction, AsyncFunction and AsyncGeneratorFunction with known texts"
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
depends_on: [9075, 9143]
related: [8907]
---

# Function constructors that no global names

## Problem

`GeneratorFunction` and its async siblings have no global: a program takes them from a prototype
(`Object.getPrototypeOf(function* () {}).constructor`) and calls the variable. The Prepared path served the texts of the
global `Function` only, so `GF("yield 1")` ended the program at run time.

## Implementation Plan

- `function-constructor-calls.ts` (new, beside `guarded-eval-call.ts`): the front end's rewrite of literal dynamic code
  gets one more arm. From the value a variable got first it guesses which constructor the callee is, and writes a
  comparison with the realm's constructor of that kind around the call. A wrong guess calls what the variable holds.
- The function stands as an expression at the start of a sloppy script (`functionExpression`, shared with
  `functionOfTexts`). Strict code gets it from a text of the built-in `Function` (`sloppyFunctionCall`, #9143).
- `guardedCall` is the comparison for `eval` and for the constructors.
- The elision of dead bindings asks for these texts too: a variable that only such a text reads stays.
- A text with an early error the joined file would not compile with is left out, so the program's other texts still run.
- `Function.prototype.toString` answers the text as given for every text written this way: an HTML-like comment
  (`<!-- x`) showed as `//-- x` before.
- `functionSourceText` and `fitsFunctionSourceText` take the keyword, so one assembler makes all four texts.
  `functionLeavingItsScope` and the new arm share `declarationOfTexts`.
- Not covered: a text with a direct eval that has no known text, arguments that are no constants, a method call such as
  `prototype.constructor("…")`, and modules. These end the program at run time as before.
- Quality: one new module with one concern, no change in the lowering, no second assembler.

## Acceptance Criteria

- The 12 ES2015 files of `built-ins/GeneratorFunction` and `Function/prototype/toString/GeneratorFunction.js` pass.
- No file of the neighbouring directories is lost; programs without such a call keep their bytes.

## Result

Prepared path, standalone, 2026-12-25, against #9143 (`claude/ir-function-text-writes`):

| Check | Before | After |
| --- | --- | --- |
| 158 files: `GeneratorFunction`, `AsyncFunction`, `AsyncGeneratorFunction`, `Function`, `eval-code` | 115 pass | 142 pass, none lost |
| `scripts/prepared-byte-identity.mts`, 805 programs | | same bytes |

`AsyncFunction` and `AsyncGeneratorFunction` files of ES2017 and ES2018 come with it.
