---
id: 8261
title: "Consume array literal spread operands in source order"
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
related: [7579, 8097, 8129]
assignee: "ttraenkler/codex"
---

# Array literal spread in standalone Prepared IR

Array literals with a spread operand stopped at admission. Allocate the result
once and thread the next index through ordinary elements, elisions and iterator
steps. Define own data properties so inherited setters cannot intercept writes.
Finish each spread before evaluating any subsequent operand.

## Validation

On 2026-12-21, compared with main 35e0121a41a9f on the same 85 test262
files covering array expressions, spread, Array.from and substr. ES2015 went
from 32/72 to 62/72 and ES5 stayed at 12/13. All 30 new passes executed
on verified standalone IR. No previous pass was lost. The remaining ES5
substr case reaches a runtime failure after compilation.

Compare custom iterator order, holes, string iteration, inherited setters and
abrupt completion with Node. Check that unary conversion preserves spread
side effects. The main baseline already converts the global object to NaN,
so check that value instead of expecting a trap.
