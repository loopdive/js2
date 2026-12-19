---
id: 8175
title: "Rename the Calendar-named generic DOM/clock capability planning seam"
status: ready
created: 2026-12-19
updated: 2026-12-19
priority: low
horizon: s
feasibility: easy
task_type: refactor
area: compiler, codegen, capabilities, dom
sprint: current
goal: ir-full-coverage
parent: 8053
related: [8169, 3523]
---

# #8175 — Rename the Calendar-named generic DOM/clock capability seam

Since [#8169](./8169-dom-program-certification.md) the standalone DOM and clock
capability planning is program-generic: any certified DOM program goes
through it, not only the Calendar example. The seam still carries the
Calendar names from #3523, which misleads readers into thinking it is an
example-specific path.

## Scope

- `src/codegen/calendar-codegen-planning.ts` → a capability-named module
  (for example `standalone-capability-planning.ts`).
- `supportsStandaloneCalendarCapabilities`, `configureStandaloneCalendarCapabilities`,
  `makeStandaloneCalendarPlanning`, `StandaloneCalendarPlanning`,
  `planSingleSourceStandaloneCalendar`, `planMultiCalendar`,
  `collectIrCalendarLoweringPlans` / `IrCalendarLoweringPlans`, and
  `src/ir/calendar-resolvers.ts` (`IrCalendarResolverPlan`) → capability names.
- Update the importers (`src/codegen/index.ts`, `src/ir/integration.ts`) and
  the `scripts/compiler-boundaries.json` rows.

Not done in #8169 because it touches `src/codegen/index.ts` and
`src/ir/integration.ts`, which the open JS-host removal slice (#8262) also
edits; it should land after that slice to avoid a conflict.

## Implementation Plan

Pure rename, no behaviour change. Acceptance: `check:prepared-bytes`
unchanged, Calendar and builtins binaries byte-identical (sha256) with IR on
and off, `check:compiler-boundaries`, `check:import-cycles` and
`check:dead-exports` unchanged.
