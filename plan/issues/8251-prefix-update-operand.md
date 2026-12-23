---
id: 8251
title: "Reject missing operands after prefix update operators"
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
related: [7761]
assignee: "ttraenkler/codex"
---

# Reject missing prefix update operands

A line terminator separates an expression from a following update operator.
The parser then recovers a missing operand as an empty identifier. Tolerating
TS1109 let this invalid program reach lowering as an undeclared name.

Check the recovered prefix operand before lowering. Keep valid prefix and
postfix updates, including a line break before a real prefix operand.

## Validation

- Standalone IR on f9677646b9054, 2026-12-21. All 199 ES5 and ES2015
  ASI and update files compared individually, 184 to 195 passes, no losses.
  All eleven new ES5 passes have verified frontend rejection.
- 32 checks passed across the new regression suite and #7761. The four
  remaining parenthesized identifier cases require separate lowering work.
