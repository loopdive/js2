---
id: 10093
title: "Record the first npm performance phase in a fresh checkout"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [6742, 10067]
---

## Problem

The December 27 public report at 10:17 UTC contains eleven performance
timeouts with no phase marker. In a clean checkout the parent's lane
directory is absent. A direct codegen marker written on b16cd780 to a new
subdirectory read back as null. The partial report creates its directory
too late for a killed worker. The historical timeouts cannot be attributed
to a specific phase from this evidence.

## Implementation Plan

1. Reproduce the missing first marker in the existing budget test in
   `tests/issue-6742-wasm-opt-budget.test.ts` with a fresh nested path.
   Check the first read, overwrite, cleanup and absence before any work.
2. In `scripts/lib/npm-compat-opt-budget.mjs`, make `writeLanePhase`
   prepare the marker directory inside its existing best-effort boundary.
   Leave the worker budget, score, timing and fallback semantics unchanged.
3. Run the budget suite and the type checker. Require that a missing phase
   still falls back to startup and that a recorded phase survives without a
   completed result file.

## Verification

The nested path test failed with a null marker before the fix. All 23
budget tests and the type checker passed on b16cd780 and again on ef1956a9.
No generated report or benchmark limit changed.
