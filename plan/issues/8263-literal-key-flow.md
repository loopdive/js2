---
id: 8263
title: "Exclude literal property names from implicit dynamic value flow"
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
related: [7354, 8083]
assignee: "ttraenkler/codex"
---

# Static keys in object literal assignments

In `pending = { done: true }`, the identifier `done` names a property. It
does not read a variable that must flow into a contextual boolean. The
implicit-flow walk visited the name as an expression and rejected the entire
iterator body. Exclude only the name node of a PropertyAssignment. Still
visit the initializer, computed key expression and shorthand reads.

## Validation

2026-12-21, standalone IR against f8bb6842d3e14 on the same 104 test262
files. ES5 stayed at 12/13 and ES2015 rose from 32/91 to 39/91. Six Array.from
cases and a Proxy descriptor case recovered, all seven verified on IR.
No previous pass was lost. A String.normalize case compiled but still failed.
Exempting the initializer instead recovered zero files and was discarded.

Compare iterator results, shorthand values and computed key evaluation order
against Node. Preserve the refusal checks for typed parameters, results and
literal bindings.
