---
id: 10447
title: "Use the emitted Linear module as the property-read profile baseline"
status: done
sprint: current
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: compiler
goal: performance
related: [7793, 9024, 10228]
---

## Problem

For a standalone build the property-read profile must identify the
uninstrumented module before optional linking. In
`src/compiler/prepared-lowering.ts` the fingerprint skips the startup pass
that ordinary emission uses. Linear memory now discards unreachable objects
even when the caller defers top-level initialization. The two modules can
therefore have different bytes before any counters are added.

## Implementation Plan

- Reproduce the mismatch with `tests/issue-7793-profiled-own-data-read.test.ts`
  on the unmodified compiler at `576e5bb9678a4d`.
- Share the decision to run the startup pass between the profile baseline
  and ordinary emission in `lowerPreparedProgram`. Keep the cold-region map
  tied to the code before startup and leave WASI commands for their host.
  Keep one lowering pipeline and one final emission for unprofiled builds.
- Check the emitted hash, positive site counts, execution of the trained
  module and rejection of an unrelated profile on both backends. Run the
  focused startup, Linear static data, cold-region and WASI tests.

## Result

On 2026-12-29 with Node 25.9.0, the original deferred test on
`576e5bb9678a4d` passed on WasmGC and failed on Linear. The emitted Linear
hash began with `5d23f3c8` and the profile carried `24325af8`. Both
backends passed the unchanged test after the fix.

The compiler now makes the startup decision in one place. Standalone emission
and the property-read fingerprint call the same finalizer. Cold-region
mapping requests the earlier form. Host services and separate RegExp linking
remain outside the fingerprint. The regression test shares its build,
execution and profile checks across both startup modes.

A separate script read one field 320 times. Before the fix its hash matched
only on deferred WasmGC. Afterwards all four combinations of backend and
startup mode matched, each with 319 own-data hits. For every combination,
both the plain and profile-guided binaries were byte-identical to their
respective pre-fix versions.

All four profile tests passed, including rejection of a wrong hash. All 120
checks in nine related test files passed. A separate count of startup passes
across seven builds showed one per ordinary build, one after mapping the
WasmGC cold regions, and zero for quick builds and WASI on both backends.
