---
id: 9644
title: "The Temporal library no longer compiles ahead: a call in an unused function contradicts a proven type"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: functions
goal: ir-full-coverage
related: [8759, 9065, 9527, 9640]
---

# The Temporal library no longer compiles ahead: a call in an unused function contradicts a proven type

## Problem

`scripts/prewarm-test262-realm-library.mjs` fails since named time zones (#9527) are on main:

```
ir/from-ast: arg 1 of call to append is string, expected f64 in splitList
```

The CI job "compile the Temporal library once" may fail, so nothing turned red: each test262 file with Temporal only compiled the library
from its text again.

`append(list, value)` gets numbers from the time zones and a string from `splitList`, which nothing in that library calls. The object flow
(`provenTypes`, #9065) follows only code that runs, so it proves that `value` is a number. That is true, but the calls of an unused function
are compiled too, and the string does not fit the f64. Three lines show it:

```js
function append(list, value) { list[list.length] = value; }
function unused(list) { append(list, "x"); }
append([], 3); export {};
```

A program drops its unused functions, a library keeps them.

## Implementation Plan

`typesInFunction` (`src/ir/functions/proven-types.ts`) also asks for the arguments of every call. The flow finds no type for one in a
function that nobody calls. Unless it is a literal of the type that all others have, the parameter and the function's result stay dynamic
values. Cost: a function with such a call in unused code loses its proof, also in a program, which drops the unused function later.

No conversion at the call instead: it would hide an argument that contradicts a proof which is wrong.

## Acceptance criteria

- The Temporal library compiles; `tests/issue-9065-proven-types.test.ts` compiles the three lines as a library.
- Octane and Acorn keep their bytes.
