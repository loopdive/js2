---
id: 9852
title: "Train Prepared guarded method edges on real calls"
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

Use the existing profile identities and heat consumer in
src/backend/wasmgc/program/call-target-profile.ts. Instrument only
the authenticated target arms in
src/backend/wasmgc/program/guarded-prototype-methods.ts. Keep wrappers
separate by source operand while training. Share counters across copies
of the same source edge. Leave the normal shared wrapper path alone.

Collect counts in tests/dogfood/wasmgc-call-targets.ts using the existing
external workload loader. Verify common targets at different sites,
misses, replacement methods, and unchanged observations in
tests/prepared-call-training.test.ts. Avoid a second dispatch matcher
or an independent heat table. Keep the training map out of unrelated
ranked analyses in src/backend/wasmgc/program/internal-gc-carriers.ts. No emitted counter on production builds.
Compare executable modules and dynamic work before and after the
existing inliner consumes the profile. Hold the full Acorn parse out.
