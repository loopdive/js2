---
id: 7995
title: "Reuse live absence proofs for compact WasmGC record prototypes"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 7983, 7984]
assignee: "ttraenkler/codex"
---

# Live absence proofs for compact record prototypes

On 2026-12-15, main `70afbe44be7d` has the same compiler, tests and scripts as the selected compact build from [PR 8058](https://github.com/loopdive/js2/pull/8058). The pinned raw Acorn 8.16.0 module has SHA-256 `23a6bfe01ae53d71e7a2deb43a5264244e492d03ecb58bd9de56a081e5fca5c9`. Re-emitting it from the captured module reproduced those bytes before instrumenting a cold and a warm self-parse. The warm parse executed 75,859 prototype walks and 151,718 nested ordinary own-name searches. An observer evaluated the existing bounded absence proof before each full lookup. The first slot was empty 126,503 times. The probe passed one different hash 21,091 times and two 4,124 times. All 23 ASTs and both API cases still matched. These are execution counts, not a time estimate.

## Implementation Plan

1. Reuse the live table inside `guardRecordPrototypes` in `src/runtime/wasmgc/values/fresh-ordinary-record-body.ts` for the authenticated single-key path in `src/backend/wasmgc/program/compact-record-access.ts`. Preserve the exact ordinary search on that parent when evidence runs out. Compare the first-slot test with the existing `proveHashedOwnAbsence` from `hashed-own-absence.ts`. Keep the ordinary path for other callers.
2. Keep the current receiver, flags, string-wrapper, table, chain-depth and explicit null-termination checks. No value or negative lookup is cached across mutation. No source-specific keys or thresholds. Keep reentrant setters, getters and strict errors observable in program order.
3. Extend the real compiled fixtures in `tests/issue-7983-compact-records.test.ts` to cover live inherited data and accessors behind hash collisions, deletion, reinsertion and reentry. Include a positive check that the new branch executes and that an uncertain case takes ordinary lookup.
4. Compare the same unchanged parser and driver, two reference lanes, the historical direct module and native V8. Verify generated Wasm imports, ASTs, token streams, APIs, mutation behavior, targeted test262 files, JS host output, module bytes and phased timings. Measure the combined effect with the [shared read consumer](https://github.com/loopdive/js2/pull/8060) when available. Choose the simplest useful implementation without assuming removed calls translate to a speed improvement.
