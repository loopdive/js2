---
id: 8247
title: "Consult Symbol.unscopables during Prepared with binding resolution"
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
related: [7354, 8135, 8213]
loc-budget-allow:
  - src/ir/from-ast.ts
assignee: "ttraenkler/codex"
---

# Resolve live object environment bindings

The Prepared lowering used HasProperty alone to choose a with record.
A matching property can be hidden by @@unscopables. Its getter can also
delete the binding before GetBindingValue or SetMutableBinding runs.

## Implementation

- After a successful HasProperty, read the live symbol property once.
  Only objects supply a blocking flag. Convert that flag to Boolean and
  continue to the next environment if blocked. Propagate abrupt completion.
- Preserve the chosen reference. Check presence again at read or write
  without running HasBinding again. A missing property yields undefined
  on a sloppy read and throws ReferenceError in strict code.
- Pass the strictness of the executing function into the environment host.
  The one-line from-ast allowance is for this field. Keep the existing
  refusal for names requiring the intrinsic Array prototype mask.
- Preserve the ordinary in operator and global environment algorithms.

## Validation

Compare the same ES5 and ES2015 with files on standalone Prepared IR.
Exercise live masks, missing names, deletion, captured strict functions,
getter exceptions and the existing object-environment suite. Proxy and
outer binding limitations are tracked separately.
