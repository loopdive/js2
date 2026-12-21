---
id: 8212
title: "Call Function.prototype through the Prepared realm"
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
related: [4385, 7354]
assignee: "ttraenkler/codex"
---

# Call the callable Function prototype on the Prepared path

The legacy provider expects a symbolic zero-argument target. Prepared
already represents Function and its prototype as realm values. Let its
ordinary method call machinery resolve the receiver and evaluate arguments.
Keep the existing provider on the lane that needs it.

## Validation

Compare argument order, abrupt completion and a shadowing parameter with
Node. Replay the Function.prototype call references across editions.
On 8640f533 the five ES5 verdicts go from two to five passes, with all
previous passes retained across the 16 recorded files.
