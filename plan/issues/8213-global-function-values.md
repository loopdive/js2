---
id: 8213
title: "Read global function values through the live realm binding"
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
related: [7354, 8004, 8135, 8210]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# Resolve global function values across object environments

ES5 with statements can resolve a name on the receiver or continue to the
outer binding. The outer values of parseInt, parseFloat, eval, isFinite and
isNaN need distinct function identities, lengths and names.

## Implementation

- Register the five non-constructible functions as configurable, writable,
  non-enumerable global properties. Append selectors to keep existing ids.
  The catalog allowance covers these rows and their shared key table.
- Read the current property through the global object environment. Preserve
  local bindings and the existing direct call plans, including direct eval.
- Populate named keys before relying on a global property miss. Keep the
  presence guard for any other incomplete owner of the same key.
- Alias calls without a native algorithm remain unsupported. A write that
  invalidates the static binding proof still prevents admission.
- `realm/global-function-values.ts` names the functions whose property the realm
  leaves out: a script declares the name, or a direct call of it stands beside
  code that may write or delete the property. Access of such a key aborts by
  name. The startup plan carries the names (2026-12-23).

## Validation

Compare identity, name, length, prototype, local and with bindings, alias
mutation, deletion and direct parser calls with Node. Replay the ES5 with
group, global function suites, eval controls and existing pristine-binding
failures. Measure the combined result with the exit and script fixes separately.
