---
id: 8285
title: "Preserve branch and loop completion values in literal eval"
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
related: [8042, 8284]
assignee: "ttraenkler/codex"
---

# Branch and iteration completion values

Use the completion local from #8284 for a final if, while, do or ordinary for. A selected if arm with no value completes with undefined even when an earlier expression produced a value. Reset on entry to each such if. An empty iteration retains the previous nonempty value. Decline nested loops, labeled jumps and exception regions requiring separate completion state. Preserve the existing admission restrictions on declarations and identifier writes.

## Validation

2026-12-21, parent b741efa8fbff9, Test262 b363f29d3c43. Across 83 ES5 and ES2015 completion tests, ES5 stays at 16/22 and ES2015 rises from 21/61 to 29/61. All eight additions execute through standalone IR. Compare executed arms, skipped bodies, break, continue and empty completions with Node. Move the former refusal of a value-producing if in #8042 to an execution assertion.
