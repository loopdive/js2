---
id: 8248
title: "Preserve Proxy receivers on entry to Prepared with environments"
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
related: [8039, 8135, 8247]
assignee: "ttraenkler/codex"
---

# Preserve a Proxy during ToObject

The default kind dispatch refused a Proxy before entering the with body.
ToObject must return the original object. Entering an empty body runs
no traps, and an exception from HasProperty during name resolution
must propagate unchanged.

## Implementation

Use the proxy-aware kind dispatch only at the with conversion. Keep the
existing handling for primitives and nullish values. Leave trap dispatch
to the operation that actually resolves or accesses a binding.

## Validation

Compare empty entry and a throwing has trap against a fresh Node realm.
Run the Prepared Proxy and object environment suites and compare the
ES5 and ES2015 with files, including has-property-err.js, on standalone IR.
