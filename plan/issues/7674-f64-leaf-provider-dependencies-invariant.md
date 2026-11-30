---
id: 7674
title: "Prepared IR path: planF64Leaves throws an invariant for a leaf provider with manifest dependencies"
status: ready
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7666, 7566]
---

# #7674 — f64 leaf providers with `dependencies` hit an invariant

## Problem
`planF64Leaves` (`src/ir/program-f64-leaves.ts`) throws `PreparedIrProgramInvariantError` for a leaf provider whose manifest row carries `dependencies`; `acceptPreparedIrProgram` and `runIrProgramDriver` do not catch it, so it would surface as a compile exception. Such rows already exist in `src/ir/runtime/manifest.ts` (`math.cosh`, `math.expm1` and others depend on `math.exp` / `math.log`). Unreachable today (the five admitted members have no dependencies), but the first of them ported off the legacy formulas hits it. Found by the #7666 round-2 review.

## Acceptance
- A leaf provider's dependencies are planned (the dependency becomes a leaf too) or the member is refused by name — never an invariant throw.
- Settle this before porting the next `Math` members (`cosh`, `expm1`, `log1p`, …).
