---
id: 8207
title: "Expose immutable well-known Symbol properties in the Prepared realm"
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
related: [7934, 8205]
assignee: "ttraenkler/codex"
loc-budget-allow:
  # #8207 (+21). Keep constructor property order distinct from the stable symbol carrier IDs.
  - src/runtime/contracts/native-realm-catalog.ts
---

# Well-known Symbol properties in standalone IR

The static selector can resolve Symbol.iterator while a computed read or
descriptor lookup on the very same constructor misses that property.

## Implementation

- Install the immutable symbol values on the constructor in own-key order.
  Keep the carrier IDs independent of enumeration order.
- Use the catalog for admission and materialize the same carriers for
  ordinary reads and descriptors. Keep symbol-keyed dependencies for held
  owners when the constructor is observable through computed keys.

## Validation

Compare all fifteen descriptors and key identities with Node, including
registry lookups, computed Array iteration and species. Against #8205 the
121-file standalone IR sample improves from 55 to 69 passes with no losses.
The ES2015 subset improves from 47 to 57 of 90.
