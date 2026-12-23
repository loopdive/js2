---
id: 8188
title: "Reuse successful whole-program checks on immutable Prepared IR"
status: done
created: 2026-12-20
updated: 2026-12-20
completed: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [7354, 8187]
assignee: "ttraenkler/codex"
loc-budget-allow:
  - src/ir/program/validation.ts
  # 2026-12-20 (#8188) Keep the verdict private beside the only complete validator.
  # Exposing its writer would let other callers settle an incomplete check.
---

# Reuse successful whole-program checks on immutable Prepared IR

Two ES2015 TypedArray toString tests exceed the normal compile deadline.
Backend acceptance and emission can walk the same frozen transaction twice.
Stage validation is optional in the test262 worker, so issuance alone proves
nothing about completion of the check.

## Implementation Plan

- Cache only the successful default verdict for an issued immutable program
  with the existing weak identity and prototype checks.
- Recheck decoded data, explicit verifier options, audits and prototype
  changes. Retry failures. Keep both backend entry points validating.

## Acceptance Criteria

- Exercise stage checks on and off, failed validation, mutable nested data,
  decoding, changed prototypes and naive dominance checks.
- Compare paired compiler times with the same worker settings and inputs.
  Keep deadline failures visible separately from longer semantic runs.
- Confirm identical optimized Acorn output against the parent.
