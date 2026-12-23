---
id: 8241
title: "Respect explicit strict directives in indirect eval from strict Scripts"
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
related: [7363, 8240]
assignee: "ttraenkler/codex"
---

## Indirect eval

Indirect eval never inherits caller strictness. A declaration text that already
carries its own strict directive can run from a strict Script without changing
its mode. Use the existing parsed directive flag. Leave sloppy bodies, escaped
string literals and directives outside the prologue subject to the old check.

## Verification

Run the three ES2015 block and switch declaration cases in both modes.
Compare the complete indirect eval directory. Test that strict block functions
do not replace an outer variable and that sloppy texts are never silently
promoted to strict mode.
