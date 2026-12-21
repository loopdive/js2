---
id: 8246
title: "Share Number parser properties with the global parser function values"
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
related: [7354, 7697, 8213]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# Expose the Number parser aliases in the standalone realm

Both ES2015 Number parser constructor checks failed at compile time on
375e81ce7da04 and with #8213 alone. A missing property would also be
non-constructible, so these checks alone cannot prove the binding is correct.

## Implementation

- Use the existing parser identities for writable, configurable,
  non-enumerable properties of Number. The catalog allowance covers the
  two references and their keys on the identity-only constructor.
- Retain the referenced functions for named reads through either owner.
  Exempt only the exact seeded references from the incomplete-key guard.
  A deleted global must remain an ordinary miss even when Number still
  owns its separate property.
- Keep the existing direct call plans. General calls through saved aliases
  still require a separately implemented native algorithm.

## Validation

Compare name, length, identity, descriptor attributes, replacement and
deletion against Node. Check the existing global deletion and with cases,
both Number parser non-constructor tests, their global counterparts and
the ES5 parseInt control on the required Prepared path.
