---
id: 8311
title: "Keep both class inheritance links when the heritage read has IR value zero"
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
related: [7106, 8167, 8310]
assignee: "ttraenkler/codex"
---

# Class heritage at initializer boundaries

The first value produced by a new module initializer chunk can have ID zero.
Treating it as an absent extends clause drops both links. In the strict
ES2015 receiver tests the emitted module lacks the prototype link calls.

## Implementation Plan

Use one explicit presence rule in src/ir/classes/class-values.ts for both
home objects and the existing class heritage helper. Keep the callable
trampoline consistent. No new runtime helper or duplicate inheritance logic.
Compare constructor and prototype links against Node at a chunk boundary.
Check ES2015 receiver verdicts with #8310 separately from main.

## Validation

Three boundary probes failed on unmodified d8e33a88e7ae. All three and
the added explicit constructor and extends null probes now agree with
Node and reject a deliberately wrong answer. The ES2015 super selection
on #8310 went from 46 to 48 of 82 with the home preparation fix alone.
Both receiver tests passed on verified IR with no lost passes.
