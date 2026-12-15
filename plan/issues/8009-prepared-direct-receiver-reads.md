---
id: 8009
title: "Preserve Prepared receiver layouts when type inference removes the base guard"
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
related: [7981, 7987, 7991, 7996, 7997, 8007]
assignee: "ttraenkler/codex"
---

# Preserve Prepared receiver layouts for direct Get

## Evidence

On 15 December 2026 the full standalone Prepared self-parse of Acorn 8.16.0 on main `97d685730306` produced optimized module SHA-256 `20f418a26180e0a31d72e5d405ac384b5e6eeb6afda90b64c9d71c83228e1c3c`. A census of these bytes counted 28,238 receiver binding calls including 18,583 getter calls. The current matcher requires a diagnostic index from the guard fusion. A direct `js.object.get(base, key, base)` has no such index. Removing an unnecessary carrier test can therefore also lose the receiver layout. [Session C's legalization plan](https://github.com/loopdive/js2/pull/7526#issuecomment-7748219766) is waiting for this boundary.

## Implementation Plan

1. In `src/compiler/ir-program-presentation.ts` and `src/backend/wasmgc/program/fused-property-read.ts`, separate authenticated Get and layout support from optional normalizer and guard support. Preserve the existing fusion, training and compact storage contracts. The direct-only path must work without diagnostic messages. Never substitute the Get slot for the fused helper.
2. In `src/backend/wasmgc/program/receiver-layout.ts` recognize the exact Get target, same single-assignment receiver local in both positions and a certified immutable string key. Count both forms in one method scan. Preserve key budgets, writer checks, structural privacy and descriptor retirement. In `receiver-layout-bodies.ts` reuse the existing binding, hit and miss code. On a direct miss pass the original base, key and receiver to ordinary Get. Keep a real diagnostic index only for fused calls.
3. Quality criterion: one descriptor protocol, one collection pass, no extra per-object storage, no broadening by source spelling, no extra guard on a data hit and no new helper in a fused-only module. Reject mismatched receivers and preserve startup, lazy object, inherited accessor, replacement and re-entry behavior.
4. In `tests/issue-7981-prepared-receiver-layout.test.ts` cover direct-only and mixed reads, exercised hits and fallback, and a distinct third argument. Compare against the JavaScript oracle. Check the real full standalone path before and after O4, public API, ASTs, tokens, mutations, JS-host bytes and affected test262 verdicts. Carry V8 and direct Wasm in timing comparisons. Separate prospective coverage from measured speed.
