---
id: 8262
title: "Dispatch Math.trunc through its realm function identity"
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
related: [7564, 8221, 8261]
assignee: "ttraenkler/codex"
---

# Math.trunc through a function value

Direct numeric calls lowered already. A saved function or dynamic receiver
could still reach the unavailable realm algorithm. Register the identity
and use the existing fixed-arity conversion and math.trunc intrinsic.
Arguments are evaluated first. Only the first undergoes ToNumber.

## Validation

On 2026-12-21, f8bb6842d3e14 and this change alone both passed 26 of
27 selected ES5 and ES2015 test262 files in standalone IR. With the source
changes from #8307 and #8339 on that base, the same selection went from
26 to 27 verified passes when adding this change. The ES5 gain is
annexB/built-ins/String/prototype/substr/start-and-length-as-numbers.js.

Check detached calls, negative zero, missing arguments, infinities, conversion
order, throwing coercion and method replacement against Node. The expected
catalog also lacked Array.prototype.toLocaleString, Symbol.for and Symbol.keyFor
on the unmodified baseline. Include these existing identities in catalog order.
