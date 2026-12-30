---
id: 10651
title: Reuse the adjacent unsigned bounds check for a linear sequence read
status: done
created: 2026-12-30
updated: 2026-12-30
completed: 2026-12-30
sprint: current
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [10622, 10647]
---

## Decision

A cached property read can already have rejected every row outside the
current key sequence. Recognize the same sequence and index locals directly
after that branch. Keep the existing element lowering and its checks for
all other cases. A different sequence, a gap, a signed comparison or a
different equality boundary invalidates the proof. Only the first operand
can use a tee. A tee in place of the second operand can duplicate a value
instead of loading an independent operand.

## Checks

Compare both branch orders on byte and integer arrays against WasmGC.
Verify the remaining comparisons in linear code as well as the results
and traps. Cover the existing word-read path separately. The two suites
cover eight cases with multiple inputs each. LLVM may already eliminate
some repeated checks. This change carries no package timing claim.
