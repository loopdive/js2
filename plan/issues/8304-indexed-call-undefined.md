---
id: 8304
title: "Preserve undefined in indexed dynamic call results"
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
related: [7739, 2856, 3053, 7589]
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
assignee: "ttraenkler/codex"
---

# Observe missing properties and unmatched captures in strict comparisons

An index operation on a returned arguments object or RegExp match array
can produce undefined. Checking the syntax alone rejected both before
lowering could show whether the result preserved the JavaScript tag.

Lower the operand once. On the Prepared dynamic lane only, allow a call
result's indexed read when the final instruction directly defines that
operand with dyn.member_get. Keep the existing tag comparison. A typed
vector load, even if subsequently boxed, supplies no such proof.

The allowance covers the comparison rule in from-ast and a query on the
builder's private instruction buffer. The query checks both the operation
and result identity in the active buffer without exposing mutable IR.

## Verification

Compare standalone IR against 9b847c5af672 on Test262 b363f29d3c43
(2026-12-21). Select ES5 and ES2015 call expressions, String match and
RegExp exec. Verify missing arguments, null, zero, single evaluation and
empty versus unmatched captures against Node. Check the typed-load
counterexample separately.

ES5 improved from 115 to 120 of 128 and ES2015 stayed at 17 of 52.
All five gains executed on verified IR. No previously passing file was
lost. The separate algorithms console-output check still failed with zero
log lines on both the unmodified base and the candidate.
