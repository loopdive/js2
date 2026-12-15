---
id: 8015
title: "Carry checked key hashes through compact record operations"
status: in-progress
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7983, 7995, 8013]
assignee: "ttraenkler/codex"
---

# Carry checked key hashes through compact record operations

## Evidence

On 16 December 2026 the full standalone Prepared Acorn self-parse with [guarded binding selection](https://github.com/loopdive/js2/pull/8096) at `2a88398203ac` used 32,468 grouped three-field initializations and 292,212 prototype table probes there. The generated code validates all key hashes before the walk, then reloads them inside the walk. The single-key path also reloads the same hash across own slots and parents.

In a diagnostic copy of that O4 module (`2864673829af5070ad74ded3f040ba69b6e62cb69eb038d39bb4242c47993b78`), skipping both prototype walks gave 31.975 ms warm versus 32.487 ms control over six process groups, with 32.444 ms for duplicate control, 71.763 ms direct Wasm and 3.985 ms native V8. Paired wall deltas were −0.29% for initialization alone, −0.62% for append and negative reads alone and −2.13% together. These altered binaries violate JavaScript semantics. They only motivate measuring composition and are excluded from release comparisons. The small isolated differences overlap control variation.

## Implementation Plan

1. In `src/backend/wasmgc/program/compact-record-access.ts` carry the already validated full string hash as an i32 through the own-slot scan and the shared prototype walk. Keep the masked probe index separate. Reuse `guardRecordPrototypes` and `proveHashedOwnAbsence` for both initializer widths and single keys. Keep key identity hits cheap. No new object fields, global roots, version counters or invalidation protocol.
2. Keep the parent and its table live at each operation. Reuse only key facts. Hash equality, missing hashes and uncertain entries still need complete lookup or ordered fallback before publishing a store. Exercise changing descriptors, collisions and grouped keys with `tests/issue-7983-compact-records.test.ts`.
3. Check generated accesses as well as behavior. Compare matched main and candidate builds with unchanged Acorn, exact ASTs, public API, tokens and mutations. Separate compile, O4, module load, initialization, harness, cold and warm parse. Include duplicate control, direct Wasm and native V8. Record size and memory separately, check host bytes and affected test262 verdicts. A smaller or simpler verified composition is worthwhile even when elapsed time is inconclusive.
