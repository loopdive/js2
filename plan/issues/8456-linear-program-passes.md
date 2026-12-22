---
id: 8456
title: "Linear memory runs the program passes"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: M
feasibility: high
reasoning_effort: high
task_type: performance
area: backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8446]
related: [8427, 8445]
origin: "Step 9 of #8379: linear memory gets the optimizations of the whole program"
---

# #8456 — Linear memory runs the program passes

## Problem

Acorn takes 92.70 ms on linear memory without the program passes and 51.62 ms with them, in one run where WasmGC takes
54.18 ms (experiment in #8446, 2026-12-22). After #8446 the passes read neutral operations, but the compiler runs them
for WasmGC only.

## Implementation Plan

- `src/compiler.ts`: the Prepared program goes through the passes first; then its backend takes it. No pass learns which
  backend follows.
- The passes expect the types as WasmGC validates them: every reference may be null (`widenNonDefaultableTypes`). Linear
  memory gets the same program. What the declared types said about null comes from the facts of #8445 where the program
  shows it; measure what the rest costs before anything is added for it.
- `src/backend/linear/static-image.ts`: a pass creates constants that read an earlier constant (`global.get`) and
  sequences filled with one value (`sequence.new`). Both get a test.

### Acceptance

- Acorn's corpus on linear: 23/23 files and 2/2 API cases. The 805 proving programs behave the same on both backends.
- Acorn on linear in the range of WasmGC, measured in one run with V8 and WasmGC. `benchmarks/suites` measured on both.
- Code quality: one pass pipeline; no backend condition in it.
