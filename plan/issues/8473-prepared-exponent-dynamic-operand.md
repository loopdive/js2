---
id: 8473
title: "Prepared IR path: `**` of a dynamic operand"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: backlog
related: [8377, 8436]
---

# #8473 — `let n = [3, 1].length; n ** 2`

## Problem

`**` and `**=` are refused when an operand holds the dynamic value ("'**' on a dynamic operand", `src/ir/from-ast.ts`), while
`*`, `/` and `%` work. In the main census of 2026-12-21 24 records name this, 22 of them in
`language/expressions/exponentiation`.

PR 8431 (#8377) gives `**` a dynamic route for operands that may be a BigInt. Start after it has landed and count again.

## Implementation Plan

The number route of the other arithmetic operators: ToNumeric of both operands (§13.15.3), then the realm's
`Number::exponentiate` (§6.1.6.1.3), in the arm where `*` and `/` are lowered. Remove the refusal in the same change.

**Code quality.** No arm of its own: `**` joins the list of operators that arm takes.

## Acceptance criteria

- The 22 files pass, or stop at a named other cause.
- `let min = 5, max = 2; min = max; min ** 2` keeps its bytes.
