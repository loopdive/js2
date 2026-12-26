---
id: 9845
title: "Train Prepared truthiness from external programs"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9839]
---

## Implementation Plan

Expose the existing Prepared truthiness profile to the benchmark compiler.
Use the same guarded carrier operations in map and use mode in
src/backend/wasmgc/program/truthiness-profile.ts. Reuse the branch recorder
in tests/dogfood/wasmgc-cold-if.ts from tests/dogfood/wasmgc-truthiness.ts
to recover warm counts per source site from the unoptimized named module.
Keep the original helper on misses, evaluate the operand once and retain
the existing source digest, thresholds and budgets. No defaults change.

Test the map/training/use round trip including cold exclusion, untaken and
mixed branches, and stale profiles. Train with pinned external programs.
Hold out the runtime Acorn self-parse. Check the exact corpus and tokens,
mutations and optimized code. Compare uninstrumented wall and thread CPU
times, bytes and dynamic work for individual and combined changes.
