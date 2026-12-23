---
id: 8325
title: "Initialize Annex B function vars before enumerating for-in receivers"
status: done
created: 2026-12-21
completed: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7377, 7964, 8135, 8321]
assignee: "ttraenkler/codex"
---

# Annex B for-in initializers

A non-strict for-in var initializer runs before the receiver, including
when there are no enumerable properties. A comma expression may return
an ordinary object as a raw reference.

## Implementation Plan

Use the existing hoisted function-var check and identifier assignment.
Keep script and with targets outside this route. Reuse the Prepared
dynamic carrier for raw references. Keep the declaration contract in
the for-in binding module and the AST driver within its line budget.

## Validation

Standalone IR with Test262 b363f29d3c43 vs 1aec7901c6d8. ES5 for-in
18 to 19 of 23. ES2015 for-in 62 to 65 of 83. No lost passes.
The five new controls exercise empty and abrupt completion, evaluation
order, raw references and unsupported binding homes. Three stale unit
expectations also failed on main. Check the mutable key against Node
and distinguish the Prepared model for declarations inside with.
