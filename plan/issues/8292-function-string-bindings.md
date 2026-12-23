---
id: 8292
title: "Resolve immediately preceding string bindings at standalone Function sites"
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
related: [7487, 7980, 8141]
assignee: "ttraenkler/codex"
---

# Resolve strings supplied to the Function constructor

A literal parameter list or function body was accepted directly but lost when
passed through a script binding. In a single standalone script, trace an
identifier back through adjacent plain string declarations. Stop at possible
effects, scope changes, destructuring or a non-string initializer. Reject
provided names and preserve the independent pristine Function check.

Use the same proof during source discovery, pairing, receipt validation and
syntax rejection. Leave non-standalone source discovery unchanged. Do not
evaluate arbitrary source at compile time or elide argument effects.

## Verification

- Compare ES5 and ES2015 Function files against cf12f72c0ec4 with the
  original Test262 harness and verified standalone IR execution.
- Check parameter and body snapshots against Node, including reassignment
  after construction and a deliberately wrong expected result.
- Reject shadowing, intervening writes, global aliases, callbacks, loops,
  unknown initializers and reads before the declaration.
