---
id: 8316
title: "Consume spread arguments in source order on Prepared value calls"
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
related: [7354, 7560, 8109, 8314]
assignee: "ttraenkler/codex"
---

# Spread arguments through a function value

On main 0e4c7c7c2a6a, all 14 ES2015 call spread files and seven generator argument spread files fail.
Collect the arguments after evaluating the reference, use IteratorStepValue for each spread and retain
the receiver and callable across side effects. Dispatch through the existing argument vector.
Keep optional calls, host detach and construction outside this change. Check abrupt completion,
overridden iteration, own data property creation and wrong answers against Node.

## Validation

Test262 b363f29d3c43, standalone WasmGC Prepared IR, 2026-12-21. The 14 call cases
move from 0 to 14 with verified IR execution. The seven generator cases also need
the indexed frame transfer from #8314. Together they pass all 21 cases. The 22 ES5
and 84 ES2015 controls cover calls, spread and array rest. Node agreement includes
a changing callee, custom iteration, abrupt steps, inherited setters, a non-callable
target, a primitive wrapper iterator and non-BMP string iteration.
