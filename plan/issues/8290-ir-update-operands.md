---
id: 8290
title: "Distinguish missing and parenthesized update operands in standalone IR"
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
loc-budget-allow:
  - src/ir/from-ast.ts
related: [4621, 6491]
assignee: "ttraenkler/codex"
---

# Preserve valid update references and reject missing operands

A line terminator before ++ or -- ends the previous expression. Reject an update whose required operand is a parser recovery placeholder through the shared early-error check. Keep valid prefix operators with their operand on the next line, including after automatic semicolon insertion. Leave general TS1109 tolerance and the test harness unchanged.

Parentheses around a valid assignment target preserve its reference. Peel only those parentheses before the existing identifier and member dispatch. The two added lines in from-ast.ts keep both update forms on that shared path. Compare numeric conversion, prefix and postfix results, stored values and a computed key evaluated once against Node.

## Validation

2026-12-21, main 5c4eaaf2ff97, Test262 b363f29d3c43. All 199 ES5 and ES2015 cases in the automatic semicolon insertion and prefix/postfix update directories pass, up from 184. ES5 rises from 172 to 187/187 and ES2015 stays at 12/12. Four new executions verified on IR and eleven verified frontend syntax negatives. No harness changes or lost passes.
