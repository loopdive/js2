---
id: 9536
title: "The old compiler refuses a program's own function named like a call of the value bridge"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: codegen
language_feature: functions
goal: maintainability
related: [9300, 9434]
---

# #9536 — The old compiler refuses a program's own function named like a call of the value bridge

## Problem

Two tests are red on main (552b9ba5a3, 2026-12-25):

- `issue-9300-strings-cross-in-packs`, "leaves a program's own function of such a name alone": with `ir: false`,
  `function __js2b_unit_at(a, b) { return a + b; }` is a compile error since PR 9337 (`954f8c6c3a`).
- `issue-8932-value-bridge`, "keeps a string function small": 2,477 instead of 2,061 bytes since PR 9278 (`ae769a7e0c`).

## Implementation Plan

- `lowerBridgeCall` (`src/ir/realm/bridge-calls.ts`) lowered these names on every path. Only the Prepared path has the calls,
  and it refuses a program that uses their prefix. So it asks whether the resolver knows the realm's jobs, which only
  that path's does. The check for a missing resolver further down goes.
- The larger module is the intended price of #9434 (texts built from pieces share a buffer), so the limit follows: 2,600.

## Acceptance criteria

- Both tests pass, and so do those of the other bridge calls (page, timers, commands, string copies).
- The 805 proving programs keep their bytes.
