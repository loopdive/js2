---
id: 8237
title: "Raise restricted global lexical errors at Script instantiation"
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
related: [7499, 7519, 8235]
loc-budget-allow:
  - src/ir/prepared-program/program-source.ts
assignee: "ttraenkler/codex"
---

## Script instantiation

ES2015 global lexical declarations that conflict with a restricted own property
must throw a realm SyntaxError before any statement runs. Selection previously
refused these scripts. Admit only explicit standalone Script entries that own a
startup unit. Keep the refusal for a class-only source with no startup terminal.

The startup plan records the conflict as executable work even for a declaration
without an initializer. Both the verifier and the presentation layer use the
same work predicate. Lower the throw before the body, while retaining ownership
of any planned closures and chunks. The two lines in the oversized source
orchestrator pass the entry identity to selection and startup planning.

## Validation

Compare bare declarations, a binding pattern, an earlier throwing statement and
local bindings with Node. Run the #7499 and #7519 controls. With #8235 enabled
for exception inspection, check the exact SyntaxError kind for the five
conflicts and the Test262 ES2015 decl-lex-restricted-global.js verdict.
