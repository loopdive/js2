---
id: 8026
title: "Carry guarded Prepared field reads through their truth tests"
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
related: [7981, 8007, 8008, 8017]
assignee: "ttraenkler/codex"
---

# Carry guarded Prepared field reads through their truth tests

## Evidence

On 16 December 2026 the full standalone Prepared [compact read groups build](https://github.com/loopdive/js2/pull/8100) produced O4 SHA-256 `e65029a6547d60ced64825b1ef2636f1fb05766f50fde342b2ef031a84061aaa`. Of 1,128,923 fused Gets in the warmed Acorn 8.16.0 self-parse, 383,580 immediately fed ToBoolean. The three option tests in Node and two in finishNodeAt together account for 162,340 of them. In two separate arm64 Node 25.9.0 profiles with 48 warm parses each, the union of the two general readers accounted for 21.50% and 21.78% of all CPU samples and the truth helper for 3.85% in each. Sampling includes callees and cannot assign precise elapsed time to an operation.

TurboFan checks the parser map before loading the options property array and its slots directly. It still checks the current values. Options copied through a dynamic loop can be anything. Profile observations can select an optimization but cannot authorize a read or a Boolean conversion.

## Implementation Plan

1. In `src/backend/wasmgc/program/receiver-layout.ts` test extending the existing private view to unreassigned parameters with repeated literal reads. Reuse only slots already allocated for methods. Preserve independent receivers, descriptor updates and the original miss continuation.
2. In `native-realm.ts` and `fused-property-read.ts` connect the registered native ToBoolean contract to the closed projection. Compare a typed consumer for a literal own-data read with the ordinary sequence. Keep the actual key, current descriptor, table and realm guards. Branch on the actual Boolean carrier or null and preserve the original conversion for any other value. Neither accessors nor diagnostics may execute twice.
3. Exercise hits, independent arguments, aliases, lazy storage, replacement, deletion, reentrant getters and throws. Compare each change and their composition with duplicate full-parse controls, native V8 and historical direct Wasm. Check full ASTs, both APIs, token streams, scoped test262 results, host bytes and module sizes. Keep compiler, optimization, module load, initialization, harness, cold and warm times separate. Retain proven reusable simplifications and report costs even when timing is inconclusive.
