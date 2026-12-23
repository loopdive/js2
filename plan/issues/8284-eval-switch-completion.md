---
id: 8284
title: "Return switch completion values from literal eval"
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
related: [8042, 7363]
assignee: "ttraenkler/codex"
---

# Return the value produced by CaseBlockEvaluation

A final switch starts with undefined even when an earlier statement produced a value. Each executed expression replaces that value, including an explicit undefined. Empty blocks, fallthrough and unlabeled breaks preserve it. A do loop with a literal false condition also consumes an unlabeled continue.

Use the same structural check during admission and lowering. Collect only expression statements belonging to the clauses, then write their dynamic results into one local in the ordinary switch control flow. Keep the existing single-chunk and separate-script requirements. Decline nested control flow with different completion rules before selection.

## Validation

2026-12-21, main 77cd9a4b30bf4, Test262 b363f29d3c43. All 50 ES5 and ES2015 switch files in standalone WasmGC. ES5 stays at 10/11 and ES2015 rises from 11/39 to 32/39. All 21 additions executed through IR. Check direct and indirect eval against Node, execution order through observable property writes, and unsupported control flow.
