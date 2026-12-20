---
id: 8191
title: "Initialize bare script let bindings and resolve lexical names hidden by ambient globals"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
# 2026-12-20 Reuse the declaration store and TDZ flag in the existing lowerer,
# and select the JS carrier where the resolver chooses lexical string storage.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/modules/module-bindings.ts
related: [7831, 8189, 8190]
assignee: "ttraenkler/codex"
---

# Script lexical storage and name resolution

On the combined #8276 and #8277 tree, 10 ES2015 files rejected a bare
let and 16 could not read a script lexical hidden by a DOM declaration.
The second group also needs a representable global for string values.

## Implementation Plan

- Initialize the Prepared Script binding through storeModuleBinding in
  from-ast.ts at its declaration. Preserve the temporal dead zone.
- In program-source-units.ts recover a unique lexical value binding only
  for ambient-only reads or writes in that same standalone JS script.
- In module-bindings.ts choose the existing dynamic carrier for standalone
  JS script lexical strings that the physical plan cannot reserve directly.

## Acceptance Criteria

- Compare reads, writes, lexical shadowing and property names with Node.
- Run the 26 ES2015 files and previously green controls with the normal
  standalone IR deadline. Keep host and legacy storage unchanged.

## Verification

Against 206388366f02, the standalone IR run passed all 26 selected ES2015
files with verified IR execution at the normal 10 s compiler deadline.
Both lexical suites passed all 12 tests. The older function-read assertion
expected a compile refusal that the baseline no longer produces. Its
replacement compares execution before and after initialization with Node.
