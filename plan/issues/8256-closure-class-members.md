---
id: 8256
title: "Give closed class expression methods in closures their own Prepared signatures"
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
related: [7842, 8192]
assignee: "ttraenkler/codex"
---

# Class expressions in closure parameter defaults

A method of a class expression in a closure was a support unit. Its
trampoline needs a terminal signature. Removing the placement refusal alone
left all 67 selected nested class cases failing, including 20 destructuring
cases that reached a missing signature.

Use the same closed-method proof at inventory and admission time. Only lift
a class expression through a closure when no method needs the outer
activation. Keep the lexical owner and check that its terminal owner is
the component containing the lifted method. Check each method signature
before lowering. Each evaluation creates fresh function objects.

## Verification

- Standalone IR on 2026-12-21, based on ab3684f3e6107. The initial comparison
  of 67 ES2015 nested class failures recovered 20 cases with class defaults.
- Compare fresh constructor, prototype and method identities, explicit
  static name overrides, invocation and supplied defaults with Node.
- Keep refusals for captures, computed names, parameter initializers and
  heritage. Local class declarations need separate binding and TDZ support.
