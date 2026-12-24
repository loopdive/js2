---
id: 9029
title: "Prepared IR path: a comparison of strings, a null test and an instanceof kept in a variable are booleans"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: xs
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: operators
goal: node-compatibility
sprint: current
parent: 8802
related: [4503, 8941, 8970]
---

# #9029 — tests that did not say they are booleans

## Problem

`const typed = typeof v === "string"; return typed && v.length;` was refused: "operator '&&' left operand of i32 has no
dynamic carrier". So was `[typed]`. A boolean and an int32 share one representation, and the IR marks the boolean
(#4503). `===` of two strings, `=== null`, `=== undefined`, `instanceof` and an iterator's `done` made the value without
the mark, and a use that needs to know refuses. It was the first stop of Node's whole `assert` program (2026-12-24):
`internal/util/comparisons.js` and `inspect.js` keep such tests in constants.

## Implementation Plan

- `src/ir/builder.ts`: each instruction whose answer is a JavaScript boolean by its meaning has the type `irBool()`:
  `string.eq`, `ref.is_null`, `tag.test`, `dyn.instanceof_fn`, `dyn.truthy`, `class.instanceof`, `iter.done`. #8970 landed
  the first five in the meantime; the last two are left here.
- `Object.is` of two strings and `Boolean(v)` lose the instructions that only added the mark.

Acceptance:

- The programs in the test agree with node; the 805 programs of `prepared-byte-identity` compile to the same bytes.
- Code quality: the mark comes from the producer, no consumer guesses.
