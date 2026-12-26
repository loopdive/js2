---
id: 9571
title: "compile() throws an internal error for a program that calls eval with a parameter"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: eval
goal: ir-full-coverage
---

# #9571 — `compile()` throws an internal error for a program that calls `eval` with a parameter

## Problem

`compile("export function run(code) { return eval(code) }", { fileName: "app.js", allowJs: true })` throws
`Error: Debug Failure. False expression.` from TypeScript instead of answering a result (main 9190ab234f, 2026-12-25).

The IR path writes such an `eval` as code of its own in the same line. The performance report (#9476) then asks for the
place of a function at column 107 of a line with 37 characters, and `getPositionOfLineAndCharacter` refuses that.

## Implementation Plan

- `locator` in `src/ir-option/edited-text.ts` counts with `lineStarts` of `src/ir/program/source-map-position.ts`
  and takes the end of the line for a place after it. Every way back to the user's text goes through this function, so no
  report, warning or source map can stop a compile this way.
- Where the text after such an `eval` stands on the same line, its column is still that of the longer line. The line is
  right. Not part of this fix.

## Result

`tests/issue-9571-eval-place.test.ts`. The emitted modules do not change.
