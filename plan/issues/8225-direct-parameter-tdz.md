---
id: 8225
title: "Throw for direct uninitialized parameter reads when taking a default"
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
related: [7926, 7928, 7961]
loc-budget-allow:
  - src/ir/from-ast.ts
  # Wire the shared parameter plan into both entry points and consume it in the binding walk.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # Four lines to request the plan for Prepared dynamic formals before creating the pending bindings.
  - src/ir/from-ast.ts::liftClosureBody
  # Same plan for closures, with one additional line to attach the recorded name.
assignee: "ttraenkler/codex"
---

## Problem

The parameter scan rejects even a function whose default is a single
reference to itself or a later parameter. A caller that supplies a value
can skip that expression altogether.

## Implementation

Record direct reads in the existing left-to-right binding scan. In a
Prepared dynamic entry, throw the realm ReferenceError when the raw
argument is undefined, before the next default or body can run. Keep
the existing refusal for nested reads and for unsupported lanes.

## Validation

On 7b39d85a008c1 and test262 b363f29d3c43 the standalone IR replay of the
30 ES2015 self and later reads rose from 0 to 30 verified passes. Check
outer shadowing, supplied arguments and abrupt completion against Node.
