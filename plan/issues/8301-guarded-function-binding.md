---
id: 8301
title: "Resolve the live global Function for nested literal calls"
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
related: [7487, 7980, 8292]
loc-budget-allow:
  # The global object must expose the existing Function constructor by identity.
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# Resolve the live global Function for nested literal calls

A nested call can run after a sloppy receiver escapes. The compiler rejected
the literal body when it could not exclude a write through that receiver.
Even an unchanged global could then reach an unsupported dynamic constructor.

Keep the static proof for known bindings. For a standalone call in a function
body with verified source and only literal strings, record a guarded call when
the only obstacle is a possible write through the receiver. Resolve the global
once at each invocation. Create a fresh function from the verified unit if the
callee is the realm constructor. Otherwise call the actual value with undefined
this and the original arguments. Preserve missing binding and non-callable
errors. Keep shadowed names, invalid source, constructor syntax and dynamic
arguments outside this extension.

## Verification

On 2026-12-21, comparing 702ed062d0c6 and the change with Test262
b363f29d3c43, the 220 matched standalone Function files moved from 132 to
137 of 202 ES5 and stayed at 4 of 18 ES2015. The global identity check and
four nested call/apply cases changed to verified IR passes. No pass was lost.
The five files differ from the adjacent string bindings in plan 8292.

Typecheck and 125 focused tests passed. Compare repeated reads against a
fresh Node realm after replacement, getter installation and deletion. Check
strict receivers, original argument order, non-callable values, and apply.
