---
id: 8223
title: "Resolve inherited call, apply and bind on realm constructors"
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
related: [7557, 7560, 8142]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  - src/backend/wasmgc/resources/native-builtin-functions.ts
assignee: "ttraenkler/codex"
---

# Inherited invocation methods on constructors

The partial constructor guard rejected inherited invocation methods even
when the complete catalog proved that the constructor had no own entry.

## Implementation Plan

- Extend the catalog proof for missing own keys to the three Function
  prototype methods. Limit the runtime exception to a held method of the
  right identity on the corresponding constructor, after an own lookup misses.
  Keep both checks together with the existing Object prototype proof.
- Keep a wrapper constructor callable when an invocation method can pass it
  to the dispatcher, including as the target of a bound function.

## Validation

Compare method identity, non-constructibility, call, apply and bound wrapper
results with Node. On 9d1017c86f9e5 and test262 b363f29d3c43 the focused set
of 18 failures gained five verified ES5 passes. Other built-in algorithms
including dynamic Function construction remain outside this change.
