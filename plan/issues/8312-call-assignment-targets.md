---
id: 8312
title: "Throw ReferenceError after evaluating Annex B call assignment targets on Prepared IR"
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
related: [3373, 7377, 8115]
assignee: "ttraenkler/codex"
---

# Annex B call assignment targets

On d8e33a88e7ae all seven ES5 assignmenttargettype cases abort. A standalone
IR prototype passes all seven (Test262 b363f29d3c43, 2026-12-21).

## Implementation Plan

Keep call target classification and the abrupt completion in one module under
src/ir/bindings. Use shared transparent expression handling, existing mutation
classification, ordinary call lowering and the realm error constructor.
Use the same operation from value, statement and live loop heads. Preserve
early syntax errors, evaluation order, empty iterations and throwing callees.
No new runtime helper or duplicate assignment walk. Compare with Node and
verify the seven original harness files plus ES5 and ES2015 controls.

## Validation

2026-12-21, standalone Prepared IR, main e0e2d9636d7f, Test262 b363f29d3c43.
The seven original ES5 files move from 0/7 to 7/7. All 34 ES5 and 66 ES2015
sampled assignment, update and loop controls pass with verified IR execution.
Eight targeted checks cover ordering, exceptional completion, receiver binding
inside with, IteratorClose and early errors. Review caught a bypass of object
environment lookup. Normal expression lowering now preserves that lookup.
