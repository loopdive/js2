---
id: 9130
title: "IR Prepared: a class generator's arguments object is withdrawn at lowering instead of refused at select"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: arguments-object, class, generators
goal: ir-full-coverage
related: [7961, 8886, 9088]
---

# #9130 — a class generator's `arguments` object is withdrawn at lowering

## Problem (measured)

`class C { *m(a = 1) { return arguments; } }` passes select on the Prepared path and is then refused when its body is
lowered ("arguments object beyond arguments.length", `demoteToLegacy`). CLAUDE.md: refuse at select, never claim a
unit and then withdraw it.

Measured on main `009190de2f` and `49481f2a5a` (2026-12-24): the row "refuses a generator returning its arguments
object at select" of `tests/issue-7961-prepared-class-elements.test.ts` was red, because the refusal carried the
lowering message, not the select message "has an `arguments` use".

Cause: #8886 (`aff4a10414`) removed the select-stage refusal of an `arguments` use for this shape. #9088 re-pinned
the row to the lowering message so the file is green, and links this issue.

## Resolution

PR 8979 (#9100, arguments in suspending class members) landed on main `542c177736` (2026-12-24) and gives class
generators an arguments frame: the program now compiles, so nothing is withdrawn. #9088 drops its re-pinned row on
merging that main; #9100's tests cover the shape.

## Implementation Plan

- Find the select-stage predicate #8886 narrowed (`src/ir/analysis/ast-scope.ts`, `hasArgumentsFrame` /
  `generatorArgumentsMethod`, and the class refusals in `src/ir/classes/prepared-class-refusals.ts`) and make select
  refuse exactly the shapes the lowering cannot serve, or make the lowering serve them.
- Acceptance: the 7961 row refuses at select again (or the program passes with Node agreement); no `demoteToLegacy`
  for the shape; 0 pass → not-pass on the ES5 sample.
- Code quality: one predicate decides "this entry has an arguments frame" for select and lowering alike.
