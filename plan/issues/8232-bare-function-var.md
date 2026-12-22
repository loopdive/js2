---
id: 8232
title: "Preserve hoisted functions across bare script var redeclarations"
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
related: [7354, 7106]
func-budget-allow:
  - src/ir/modules/module-init-plan.ts::buildIrModuleInitPlan
loc-budget-allow:
  - src/ir/from-ast.ts
assignee: "ttraenkler/codex"
---


# Hoisted functions and bare var declarations

GlobalDeclarationInstantiation creates one binding for a function and
a same-name var. A bare var supplies no initializer. Allocating a second
global or writing undefined in its place can lose the hoisted value.

## Scope

Classify bare top-level script declarations once. Use the same decision
for Prepared storage, module initialization and statement lowering.
The four added lines in the initialization plan advance the declaration
ordinal even when no storage is allocated. This keeps later global IDs stable.
Keep the existing checks for initialized declarations, pattern bindings,
loops and modules. Exercise both declaration orders, neighboring bindings,
repeated declarations and later assignment.

## Evidence

Standalone IR on ea766f19e88d4 with Test262 b363f29d3c43 passed 3 of 7
previously refused cases. Both ES2015 global redeclaration orders pass
alongside ES5 S13.2.1_A6_T3. The two RegExp cases reach a separate
function-to-string refusal. The other two cases have initializers.
