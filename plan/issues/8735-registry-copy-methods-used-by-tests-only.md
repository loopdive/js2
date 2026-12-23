---
id: 8735
title: "AllocSiteRegistry: four copying methods have no caller outside tests"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: easy
reasoning_effort: low
task_type: refactor
area: ir
goal: ci-hardening
related: [8726]
---

# #8735: AllocSiteRegistry: four copying methods have no caller outside tests

Since #8726 the compiler reads a registry over a snapshot in place (`AllocSiteRegistry.overSnapshot`).
`capturePreparationData`, `captureSnapshot`, `restorePreparationData` and `fromSnapshot`
(`src/ir/analysis/alloc-registry.ts`) copy the graph and are called by tests only (`grep` on 2026-12-23).

## Implementation Plan

- Tests that need a registry over a snapshot use `overSnapshot`; tests that need an own copy call
  `copyIrPreparationData` themselves.
- Remove the four methods, and with them the checks of their copying in `issue-3518-preparation-allocation-replay`. The
  checks of `copyIrPreparationData` itself stay.
- `issue-3518-allocation-runtime-seam` pins the member list and changes with them.

### Acceptance criteria

- No method of `AllocSiteRegistry` without a caller in `src/`.
- The malformed-snapshot refusals (`assertAllocRegistrySnapshot`) stay tested, through `overSnapshot`.
