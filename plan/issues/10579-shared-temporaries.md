---
id: 10579
title: "Keep temporary object proofs in shared IR"
status: in-progress
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: feature
area: compiler
goal: performance
related: [9568, 9668]
assignee: ttraenkler/codex
---

# Keep temporary object proofs in shared IR

The escape analysis already identifies ordinary objects whose lifetime ends
with the creating function. Previously only a linear compilation received
the proof. A paired build reported a missing step and could prepare the
program again even when a sealed constructor already carried the proof.

Keep the existing `object.temporary` marker until the backend consumes it.
Linear memory uses its current block reclamation path. WasmGC consumes the
reference with `drop`, preserving the operand's evaluation and leaving
reclamation to the engine. A raw module may contain an extra read and drop
for each such marker. Wide loops and searches retain their existing checks.

The paired test compares both complete compile results with independent
builds for a constructor passed to a helper. The ordinary temporary tests
exercise escaping references, recursion, reentry and exceptions. The
Acorn 8.16.0 driver exposes four temporary construction sites. Counting
those sites alone says nothing about total runtime.
