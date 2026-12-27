---
id: 9870
title: "TypeScript's type errors are optional"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir-option
goal: ir-full-coverage
sprint: current
related: [9018, 9818, 9854]
# 2026-12-26: src/index.ts declares CompileOptions; the new public option and its comment take five lines there.
loc-budget-allow:
  - src/index.ts
---

# #9870 — TypeScript's type errors are optional

## Problem

On the IR path js2 refuses a TypeScript program in which TypeScript finds a type error. Reporting them needs
TypeScript's whole checker, which the plan to drop the `typescript` package takes out. Users have their type errors
from `tsc` or their editor already. JavaScript files lost theirs in #9818.

The project lead approved the plan on 2026-12-25 (steps) and 2026-12-26 (start of this step): an annotation is a hint,
type errors become an extra to ask for. A declared type that is wrong behaves as in JavaScript.

## Implementation Plan

- A compile option `checkTypes` (`--check-types`), off by default. `checkerErrors` and `sourceErrors` in
  `src/ir-option/compile.ts` read TypeScript's syntax errors alone without it. No other module knows the option.
- js2's own early errors and TypeScript's syntax errors still refuse a program.
- A program with a wrong type gets exports whose results may be anything (`mayAnswerOther`, which exists for exports that
  are assigned again), so `run(): number { return "abc" }` returns the text and not `NaN`.
- The legacy compiler keeps its check: it takes a declared type for a fact.

## Acceptance

- Each kind of wrong type compiles, and gives what Node gives for the same JavaScript, on standalone and linear memory.
- Programs without type errors keep their bytes.
- With `checkTypes` the errors and their places are the old ones.
- Quality: one place decides which errors are read; no second option of the same meaning.

## Result

- `tests/issue-9870-optional-type-errors.test.ts` runs wrong arguments, results, variables, fields, elements and casts
  on both backends and compares them with JavaScript.
- All 276 TypeScript programs of `tests/fixtures/prepared-proving-programs.json` compile to the same bytes as on the base
  (`271d1918a`, 2026-12-26).
- Four tests of `issue-9177` failed on main since js2 has `structuredClone`. They now ask for `reportError`.
- Five tests expected a type error by default. They now ask for it with `checkTypes: true`.
- An unknown name (`return nope`) gives no compile error by default any more. Reading it throws a `ReferenceError`, as in
  JavaScript. `--check-types` reports it.

- Review with fresh context: about 115 programs with wrong types against Node on both backends. Inside a program nearly
  all behave as in JavaScript. Errors that say nothing about a value's type (`e.message` of an unknown `e`) first made
  the exports 100 KB larger; they no longer count.

## What stays

What crosses an export still follows the annotation, as before this change:

- A wrong result that TypeScript does not report gives `NaN`: `return "abc" as any` as `number`, `@ts-ignore`, a value of an
  unknown type, a wrong overload.
- An argument from the host is converted to the declared type: `f("5")` passes `5`.
- `export const run: number = () => 5` is not exported.


TypeScript's checker still runs to find out whether a type is wrong, because the types of an export's result still come
from it. Once js2's own flow describes the exports, `wrongTypes` goes and nothing asks for type errors by default.
