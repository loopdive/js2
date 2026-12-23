---
id: 8321
title: "Use GetIterator for raw reference operands of prepared for-of loops"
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
related: [8113, 8115, 8129, 8316]
assignee: "ttraenkler/codex"
---

# Reference operands of prepared for-of

At 16b7a835aade a literal object or null can have the raw externref type.
The typed loop then refuses an assignment head before it reaches GetIterator.
The observable result must be the live iterator or a catchable TypeError.

## Implementation Plan

Use the existing raw reference test on the Prepared dynamic lane. Reuse
the dynamic carrier boundary, assignment, protocol and iterator closing.
Keep the string representation guard and native vector and host routes.
Check nullish values, missing methods, receiver identity, getter effects
and target evaluation against Node. Replay the complete ES2015 for-of
and ES5 for-in groups on the same baseline.

## Validation

Against 16b7a835aade with Test262 b363f29d3c43 the synchronous route
recovers head-expr-obj-iterator-method.js and head-expr-to-obj.js.
ES2015 for-of moves from 609 to 611 of 677, ES5 for-in stays at 18 of 23.
The 19 focused tests pass. Async iteration keeps the original routing.
An independent Object.prototype symbol definition still traps on the
baseline even without a loop. The getter test uses an own accessor.
