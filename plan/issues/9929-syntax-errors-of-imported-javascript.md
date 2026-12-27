---
id: 9929
title: "IR path: a syntax error in an imported JavaScript file is accepted without a message"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: syntax-errors
goal: core-semantics
sprint: current
related: [9363, 9177, 9870, 9863]
assignee: "ttraenkler/claude-typescript-parser"
---

# #9929 — Syntax errors of imported JavaScript

## Problem

`compileMulti({ "app.js": 'import { g } from "./g.js"; …', "g.js": "export const g = ;" }, "app.js")` succeeds with an empty
list of errors. The same error stops the compile in the entry file, and in an imported `.ts` file. Measured on main 69bdfd201
with eight kinds of errors, `.js` and `.mjs`, `compileMulti` and `compileProject`: all accepted, most with a warning that the
code throws when it is reached.

`sourceErrors` in `src/ir-option/compile.ts` skipped JavaScript in a graph of files on purpose (#9363), because a CommonJS file
may return at its top level.

## Implementation Plan

- `sourceErrors` asks the gate it already has for each JavaScript file. A CommonJS file is judged as what Node makes of it, the
  body of a function, where the early errors allow a `return`. In a graph any file without `import` and `export` can be one,
  and each `.cjs` file is.
- Errors are reported of the JavaScript files that fail, and as before of all TypeScript files.
- The early errors took `a ? n = await x : y` and `case await x:` for a label, and the same with `yield`. Valid packages have
  that (`prettier/standalone.mjs`). An `await:` label is already reported by the check for a missing operand, so its own check
  goes. A `yield:` label is always a statement of its own.
- Clean-up: the options of the early errors, written out three times, become one type.
- This reverses one decision of #9363, that an error in a dependency is tolerated. Node does not load such a file either.

Acceptance: each kind of error stops the compile with file and line; no file that Node accepts is refused.

## Result

`tests/issue-9929-syntax-errors-of-imported-javascript.test.ts`. The gate against Node's own parser, 2026-12-27:

| Files | Refused although Node accepts them |
| --- | --- |
| 15,307 distinct `.js`, `.mjs` and `.cjs` files of `node_modules` | 0 (7 without the two repairs) |
| 6,385 of the npm corpus | 0 |

The gate costs about 0.1 s for Acorn and 3 s for the 9 MB of `typescript.js`.

## Left

A file given to `compileMulti` that nothing imports is judged as well, as TypeScript files already were.
