---
id: 10231
title: "A `.cjs` file is compiled as strict module code"
status: ready
created: 2026-12-28
updated: 2027-01-01
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bug
area: compiler
language_feature: commonjs
goal: npm-library-support
sprint: Backlog
---

# #10231 — `.cjs` files and sloppy mode

## Problem

`{ function h() { return 7 } } console.log(h())` prints 7 in Node and as `h.js` compiled by js2. As `h.cjs` the
compiled program ends with `ReferenceError: h is not defined`: a function that is declared in a block stays in the block,
as in strict code. A function body shows it too:
`function f(c) { if (c) { function g() { return "g" } } return typeof g === "function" ? g() : "none" }` answers "none"
for `f(true)`. Measured on 2026-12-28 with the command line of main f09f71ab46 (WasmGC, linear memory and WASI, with
and without the optimizer); main b053613b does the same.

A CommonJS file is sloppy code unless it says `"use strict"`.

## Implementation Plan

Likely cause, not proven yet: TypeScript sets `externalModuleIndicator` on every `.cjs` file (the comment at
`isCommonJs` in `src/ir-option/compile.ts` says so), and `src/ir/` asks `ts.isExternalModule(file)` to tell strict
Module code from a Script.

1. Prove it with the two programs above.
2. Correct the answer in one place, where the source files are made (`src/checker/multi-file-paths.ts` and its caller):
   a `.cjs` file without `import`, `export` or `import.meta` gets no indicator. No new predicate at the readers.
   `isCommonJs` then needs no case of its own for `.cjs`.

## Acceptance criteria

- Both programs print the same as in Node, as `.cjs` and as `.js`, on WasmGC and linear memory.
- `"use strict"` at the top of a `.cjs` file still keeps the function in its block.
- The CommonJS tests pass as before, and `.js` and `.mjs` programs give the same bytes.

## State 2027-01-01

Issue 11028 made the code of CommonJS files sloppy, by a directive that the makers of the module write. So the second
program answers as in Node, and the first one does where the file is imported. Left: the first program as the entry
file, `{ function h() { return 7 } } console.log(h())`. Its call stops with an error that names it. The entry becomes a
module, whose top can't bind the function of a block outside of it; the form with a function around the code
(`loadedCommonJs`) can, and the entry would have to take it.
