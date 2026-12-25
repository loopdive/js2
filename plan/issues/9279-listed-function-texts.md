---
id: 9279
title: "Prepared path: dynamic functions whose constructor or text comes from a list"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: low
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2023
goal: ir-full-coverage
sprint: current
related: [9230, 9075, 8907]
---

# #9279 — `for (const ctor of [Function, GeneratorFunction]) ctor("…")`

## Problem

Two test262 files run dynamic code out of a list, which no guess at a callee or a text covered:

- `language/comments/hashbang/function-constructor.js` (ES2023) calls each of the four function constructors with a text
  that holds a `#!`, which is a SyntaxError.
- `built-ins/Function/prototype/toString/built-in-function-object.js` (ES2016) runs `new Function("return " + row.source)`
  for each of 86 rows.

## Implementation Plan

- `src/ir/eval/first-values.ts` (new): what a variable holds first, moved out of `function-constructor-calls.ts`, and the
  elements of the list that a `for`-`of` or a `forEach` gives it.
- `function-constructor-calls.ts` takes every constructor of the list. `guardedCall` takes one arm for each.
- `known-function-texts.ts` finds the texts of a list, or of a property of its elements, beside those of the calls of a
  function. Both ways give the arguments' operands their text, and one function makes the pieces.
- `constantStringValue` asks its caller for any operand that is no constant, not only for a name.
- `certainlyThrows` (`src/frontend/eval/script.ts`): a text whose first parse error is a misplaced `#!` is invalid.
- Every guess is compared at run time, so a wrong one costs nothing.

## Acceptance criteria

- The first file passes. The second gets past its texts.
- No file of the neighbouring directories is lost, and the bytes of the 805 comparison programs stay the same.

## Result

- `hashbang/function-constructor.js` passes.
- `built-in-function-object.js` runs all its texts with #9278, #9282 and #9289, and then stops at `Intl`, whose services
  the realm does not hold.
