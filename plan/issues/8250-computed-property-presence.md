---
id: 8250
title: "Prove computed property absence for Reflect.has and in"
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
related: [7934, 7979, 8039]
assignee: "ttraenkler/codex"
---

# Prove computed property absence

The Prepared path refused every miss when the property name was only
known at runtime. Distinct Symbols can have the same description.
Reflect.has must distinguish them without reading a property value.

## Implementation

- Reuse the canonical key and the initial presence query. Preserve proxy
  dispatch and the existing rules for known keys.
- Prove a computed string miss over the ordinary chain and check for
  omitted realm properties. For symbols reuse the protocol owner checks
  from member access without performing a Get.
- Refuse ambiguous chains rather than reporting false.

## Validation

Compare ES5 and ES2015 cases for in, Reflect.has, Proxy has, Symbol
and with. Check fresh symbols, inherited properties, getter effects,
single key conversion, virtual string indices and incomplete intrinsics.
