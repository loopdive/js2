---
id: 10655
title: Measure profile-guided fields in the native TypeScript checker
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10523, 10649, 10650, 10654]
---

## Problem

The native TypeScript benchmark trains LLVM but never tells the IR compiler
which eligible fields were read. The historical observation of 158,461
misses in 1,328,450 direct field reads gives no estimate of the time the
alternative layout saves. Training and timing must use separate modules.

## Implementation

Use the [checker and emit driver](../../benchmarks/typescript-check-emit/README.md)
to collect a field order on its full graph. Reuse the captured module only
after checking the inputs, the module bytes, the full answer and the ranking.
Compile again with that order. Compare static and ranked builds with and
without LLVM training in one balanced run against Node and Bun AOT.
Keep the short npm transpilation workload separate.

## Evidence

Eight driver tests passed, including the pinned 21,738-code-unit answer,
field-profile replay, tampering, an incorrect answer of the same length and
rejection of counter exports in measured modules. The small Linear fixture
trained on two fields, then passed both native checks with LLVM 22.1.8.
The fixture is a functional check. Full TypeScript runtime, peak memory,
module size and build cost still require the expensive comparison.
