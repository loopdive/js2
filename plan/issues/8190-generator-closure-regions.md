---
id: 8190
title: "Keep generator closure construction within a single native state helper"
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
related: [8123, 8124, 8128, 8137]
assignee: "ttraenkler/codex"
---

# Preserve closure identity in generator helpers

A closure used for both function initialization and publication has two
readers. Single-reader fusion leaves the raw closure on the generator frame,
which can hold only native scalar carriers. This prevented 80 ES2015
destructuring cases from reaching execution.

## Implementation Plan

- Count all uses including nested buffers and block terminators.
- Keep a contiguous closure construction in one helper only when all internal
  results stay inside and the final result fits the native frame.
- Preserve instruction order and allocation identity. Stop at control flow,
  slot operations and suspension. Retain refusals for escaping intermediates.

## Acceptance Criteria

- Compare identity, name, captured data, resume behavior and exceptional
  completion with Node. Retain negative controls on unsupported frame types.
- Run the 80 affected ES2015 files with the normal standalone IR deadline.
