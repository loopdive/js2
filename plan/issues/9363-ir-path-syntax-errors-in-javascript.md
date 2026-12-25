---
id: 9363
title: "IR path: a syntax error in a JavaScript entry compiles and only throws when it is reached"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: syntax-errors
goal: core-semantics
sprint: current
related: [9177, 8980, 9004, 1931]
---

# #9363 — Syntax errors in a JavaScript entry

## Problem

Since #9177 the IR path is the default. For a JavaScript entry it skipped the gates that refuse a program with a syntax
error. Measured with `compile()` on main 1778ad72df, 2026-12-25:

| Source, as `.js` | Legacy compiler | IR path |
| --- | --- | --- |
| `let a; let a;` | error | success, throws when reached |
| `return 1` at the top level | error | success |

A TypeScript entry was refused, but an error that only the early-error pass knows (`if (1) class C {}`) came back as a
failure with an empty list of errors.

## Implementation Plan

- `src/ir-option/compile.ts`, `sourceErrors`: the gates `compiler.ts` already has. `sourceFailsCompileGates` for each
  TypeScript source, `sourceFailsToParse` for a lone JavaScript text. JavaScript in a graph of files stays tolerated, as in
  `validatePipelineSource`: a CommonJS file there may return at its top level.
- The refusal lists the checker's errors and the early errors, in the legacy compiler's order.
- `typeErrors` becomes `checkerErrors` with the sources it reports as a parameter, so both callers share it.
- Not here: a missing expression (`let x = ;`), which both compilers accept with a warning: #9004.

Acceptance: every refused form reports the same rows on both paths; a dependency with an error still compiles; no gate is
written twice.

## Result

`tests/issue-9363-ir-path-syntax-errors.test.ts`: eight forms with the rows of the legacy compiler, one dependency and one CommonJS project.
