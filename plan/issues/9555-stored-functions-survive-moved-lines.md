---
id: 9555
title: "IR: stored functions are found again when an error message names another line"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
parent: 9375
related: [9188, 9376, 9388, 9021]
assignee: "ttraenkler/claude-incremental-rebuild"
# 2026-12-25: one field of an instruction, declared where all instructions are.
loc-budget-allow:
  - src/ir/core/nodes.ts
---

# #9555 — Stored functions are found again when an error message names another line

## Problem

Code the compiler cannot compile throws an Error that names its place (#9021):
`Not supported by js2: … (m.mjs:5898:22)`. The line is part of a string
constant, so a line added above such a function makes it another function for
the store (#9188). Measured 2026-12-25 on `8c5e57982` (main with PR 9384): after
a new first line in Acorn, 264 of 1,872 look-ups find no answer.

## Implementation Plan

- The two places that make an error whose message may name a line (`realmError`
  and `emitThrowNativeError`) mark its `string.const` with `message: true`.
- `relocatable-function.ts` numbers the text of a marked constant, as it does
  names and ordinals. No second mechanism.
- The two passes of a stage that read the text of a constant
  (`constant-fold.ts`, `batch-string-concat.ts`) leave a marked one alone. The
  rule of `functionStage` holds: a result does not depend on what is numbered.

The mark is a field. A look at the text itself would not do, because a program
can hold a string that starts the same way and take its length.

Acceptance: the same bytes without a store, while it fills and from it; the
emitted code does not change; a moved function costs no question.

## Result

| Acorn, a new first line | Look-ups without an answer, of 1,872 |
| --- | --- |
| Before | 264 |
| After | 24 |

- Acorn has the same bytes as before the change, for both texts.
- All 805 proving programs have the same bytes without a store, while it fills
  and from it.
- The time of a build does not change noticeably: a look-up saves little yet
  (#9375).
- Reviewed with fresh context: no wrong result found. The tests it missed (each
  mark, each pass) were added.
