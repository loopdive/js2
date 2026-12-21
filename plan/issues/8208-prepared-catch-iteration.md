---
id: 8208
title: "Use iterator binding initialization for Prepared catch parameters"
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
related: [7928, 8109, 8129]
assignee: "ttraenkler/codex"
---

# Array binding in catch clauses

An exception may carry any value. A catch parameter has no initializer
whose static type can prove which iterator the binding will observe.

## Implementation

- Retain the string iterator when an array pattern belongs to a catch
  parameter, including a pattern nested under another binding element.
  Stop at the binding boundary so declarations in the body are unaffected.
- Admit array catch bindings on the dynamic Prepared lane only when the
  resolver supplies protocol iteration. Use the existing binding walk for
  defaults, elisions, iterator close and abrupt completion. Keep TDZ checks.
- Compare nested Unicode strings, arrays and non-iterable throws with Node.

## Validation

Against 623f37c, standalone IR passes 88 of 90 ES2015 try/dstr files,
up from 32 with no lost passes. Two generator cases with Test262Error
still trap. The three ES2018 object-rest cases still refuse before execution.
