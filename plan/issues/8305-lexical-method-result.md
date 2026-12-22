---
id: 8305
title: "Preserve dispatched primitive method results in lexical storage"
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
related: [7831, 8049, 8303]
loc-budget-allow:
  - src/ir/modules/module-bindings.ts
assignee: "ttraenkler/codex"
---

# Preserve dispatched method results in lexical bindings

An unannotated top-level let or const can be inferred as a number or
boolean from a primitive method's library signature. A replacement method
may return any JavaScript value. Prepared IR dispatch already returns the
carrier, but the scalar global used to reject the initializer.

Use the primitive method predicate from lowering when selecting an owned
lexical home. Honor that decision before committing to an inferred scalar.
The two-line allowance in the module resolver keeps this decision next to
the existing scalar choice. Annotation, startup ownership, TDZ handling
and storage compatibility checks stay in place.

## Verification

On 2026-12-21 with Test262 b363f29d3c43, compare the same 91 standalone
IR files. On main 9b847c5af672 ES5 stays at 64/66 and ES2015 at 4/25.
Three primitive search cases now compile but still encounter the missing
symbol dispatch. With plan 8303 at 932cef98cba5 on both sides, ES5 stays
at 64/66 and ES2015 improves from 16 to 19/25. All three gains ran on
verified IR and no passing file was lost in either comparison.

Both new Node agreement cases reproduce the storage mismatch on main
and pass here. They cover lexical reads, reassignment, replacement with
an object result, identity and call count. All 16 focused tests pass.
