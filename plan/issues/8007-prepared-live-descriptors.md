---
id: 8007
title: "Reuse live descriptors across Prepared receiver and property reads"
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
related: [7977, 7981, 7984, 7996, 7997, 8003, 8006]
assignee: "ttraenkler/codex"
---

# Reuse live descriptors across Prepared reads

## Evidence

On 15 December 2026 the full Prepared self-parse of Acorn 8.16.0 on main `0a1f966ec913` returned 422 statements. The O4 module SHA-256 was `2e457f655ebf978b9f32392ff4a90ea2f3235ac180748e079b1e6a88f5f6dcc0`. Instrumenting the existing module twice gave the same counts.

- Of 1,958,470 receiver reads, 1,930,232 already hit the live data descriptor. Of 28,238 entries into the binder, 18,583 found an inherited accessor and then repeated the entire lookup. The getter itself ran once.
- Of 1,212,606 remaining fused reads, 349,668 saw one options object and 185,745 saw 56 token-type objects. These reads all found own data. This observation guides the experiment. It proves nothing about future receivers.
- An earlier attempt to duplicate the complete hinted check inside callers removed 216,231 helper calls and no probe iterations. The paired median time fell 0.41% with a 0.43% difference between identical controls. The optimized scanner body grew 544 bytes. Compare a shared hot path and cold continuation before copying guards to any more sites.

## Implementation Plan

1. Measure the live descriptor case in `src/backend/wasmgc/program/receiver-layout-bodies.ts`. Preserve the exact evaluated receiver. Publish only validated bindings before any user code. On access, read the current getter or current value. Never cache the returned value. Check own replacement, prototype mutations, reentry and throws.
2. Compare a short data read in `receiver-layout.ts` and `module-field-reads.ts` against explicit descriptor flags. Prove the representation contract or retain the flags. Test null, undefined, deletion and accessor conversion. Preserve the existing key, ownership and table checks.
3. In `fused-property-read.ts`, compare a shared success path for own data with the general lookup and its exact diagnostic fallback. Use only facts available to the closed standalone backend. Preserve the compact record null-table guard and profiling.
4. Exercise the emitted functions in `tests/issue-7981-prepared-receiver-layout.test.ts` and adjacent suites, checking calls as well as observable results. Compare per-case test262 outcomes across affected editions and byte identity of host fixtures.
5. Measure the unchanged self-parse with duplicate controls, native V8 and historical direct Wasm. Keep startup and build times separate. Check ASTs, tokens, public APIs and mutations. Compare native instruction counts and heap usage with the same baseline. Preserve useful shared machinery even when a single change is inside measurement noise.
