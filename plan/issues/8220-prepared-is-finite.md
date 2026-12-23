---
id: 8220
title: "Apply the global isFinite conversion before testing finiteness"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 8219]
loc-budget-allow:
  - src/ir/from-ast.ts
assignee: "ttraenkler/codex"
---

# Global isFinite calls in Prepared scripts

The realm already tests a converted number for finiteness in Number.isFinite.
Global isFinite needs ToNumber first, including its observable effects.

## Implementation Plan

- Bind ordinary direct calls to the current library declaration only when
  the global is pristine. Retain the existing treatment of shadowed names.
- Reuse the conversion of the first argument after all argument effects.
  Treat a missing argument as undefined and test the resulting NaN.
- Share the numeric predicate with Number.isFinite. Keep the driver change
  limited to the resolver declaration and dispatch.

## Validation

Compare missing arguments, infinities, finite values, coercion order,
exceptions and a local callable with Node. Replay isFinite and isNaN on
the parent, the candidate and the combination with #8219.
