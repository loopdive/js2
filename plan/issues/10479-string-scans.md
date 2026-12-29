---
id: 10479
title: Reduce repeated string work when consumers read the full text
status: in-progress
created: 2026-12-29
updated: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

Inspect the prepared IR for a UTF-16 walk over a dynamic string. Separate
the costs of building the value, reading one unit and consuming every unit.
Reuse the existing string proofs and packed instruction editing support in
src/ir/passes. Keep the ordinary path for mutable inputs and observable
conversions. Check correctness on both standalone backends against Node,
including empty strings, surrogate code units, aliases and mutations.
Compare native output on the same drivers with Bun and Node, with independent
checksums. Share recognition with related passes and avoid a second lowering.
