---
id: 8131
title: "Prepared IR path: keep yield-free loops and branches of a generator body whole instead of splitting them into plan states"
status: backlog
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: backlog
related: [8128]
---

# #8131 — yield-free control flow in a generator stays whole

## Problem

Filed from the #8128 review. The generator producer's state graph (`src/ir/suspending-state-graph.ts`) takes apart
every structured control instruction that `rewriteNativeControl` cannot keep whole (`decomposes` in
`src/ir/async-linear-prepare.ts`), whether or not it contains a suspension. A loop with no `yield` inside a generator
body (for example a counting `for` before the first `yield`) therefore becomes plan states joined by `goto`/`branch`:
each iteration runs through the frame's state dispatch and writes its slots through phi `updates` (frame spills)
instead of running as one Wasm loop over locals.

## Direction

Decompose only the control instructions that contain a suspension (at any depth) or whose exits the graph must see
(`br.label` to an outer label, `early.return`); lower the rest whole into the current state's body, with their slot
reads and writes mapped onto locals of the state's helper. Measure the size and speed of a generator with a hot
yield-free loop before and after (unoptimized and `-O`).
