---
id: 8221
title: "Expose the four Number predicates as live realm functions"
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
related: [7350, 7561, 8220]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# Number predicates on the standalone IR path

A static operand plan refused dynamic values. The realm also refused the
function properties, preventing inspection of their names and arities.

## Implementation Plan

- Expose the four existing catalog methods on Number. Append their selectors
  and use the same names for detached calls and member dispatch. The new
  catalog lines belong with the constructible and callable identity tables.
- Dispatch on the actual function identity and argument kind. Only unbox a
  Number. Objects, symbols and omitted arguments return false without conversion.
- Compare aliases, overwrites, deletes and numeric boundaries with Node.

- Keep the conversion methods required by a held wrapper prototype after
  a descriptor operation. Compare live wrapper aliases with Node and update
  the catalog assertions for the existing Symbol and Array methods.

## Validation

At 9d1017c86f9e5 with test262 b363f29d3c43 the four predicate directories
passed 14 of 34 cases before and 34 of 34 after. All results in the latter run
were verified on standalone IR. Sixteen gains match the ES2015 failure list.
Number.parseFloat and Number.parseInt identities remain a separate task.
