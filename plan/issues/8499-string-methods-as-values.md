---
id: 8499
title: "String.prototype methods read as values cannot be called where the realm holds no body for them (Prepared)"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Backlog
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8438]
---

# #8499 -- String.prototype methods read as values cannot be called where the realm holds no body for them (Prepared)

## Problem

On main b8631823f1 (Prepared path):

| Program | node | main |
| --- | --- | --- |
| `String.prototype.codePointAt.call("b", 0)`, with a function in the program | 98 | aborts, "call through a value of a built-in the realm cannot call" |
| `var f = "ab".codePointAt; f.call("b", 0)` | 98 | aborts, "member read 'codePointAt' of a string needs String.prototype's properties" |
| `[0].map(function (i) { return "ab".codePointAt(i); })` | 97 | the function's body is an abort, "method call .codePointAt(...) on string not in slice 4" |

It costs `built-ins/RegExp/escape/escaped-otherpunctuators.js`, which calls the method on the character of a for-of.

## Implementation Plan

- Not measured yet: which other String.prototype methods answer directly and not through a value, and what each costs in
  the corpus. The first step is that list, from one run.
- #8438 (method values of primitives) covers the read of the value; this issue covers the bodies the realm lacks.
- Quality criterion: a method gets one algorithm (`string-method-algorithms.ts`), used by the direct call and by the
  value.
