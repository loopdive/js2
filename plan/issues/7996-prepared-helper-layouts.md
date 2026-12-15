---
id: 7996
title: "Reuse guarded own-property descriptors across Prepared runtime helpers"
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
related: [7981, 7983, 7984, 7995]
assignee: "ttraenkler/codex"
---

# Share receiver layout proofs with internal helpers

## Evidence

On 2026-12-15 the unchanged Acorn 8.16.0 self-parse on the standalone Prepared compiler from [PR 8058](https://github.com/loopdive/js2/pull/8058) executed 2,094,737 ordinary own-property searches after initialization and a cold parse. Re-emission reproduced SHA-256 `23a6bfe01ae53d71e7a2deb43a5264244e492d03ecb58bd9de56a081e5fca5c9` before probing. Both instrumented modules passed all 23 AST and 2 API comparisons.

Three internal helpers accounted for 635,470 receiver and immediate prototype searches. The live layout contained the same descriptor for 335,092 of 447,792 searches in the token region, 97,184 of 97,194 in the word scanner and 89,324 of 90,484 in the trivia scanner. The total of 521,600 counts both halves of a verified inherited pair. An inherited descriptor cannot prove an own write. These counts measure reuse opportunities, not a speed estimate.

## Implementation Plan

1. On main `9eaea0239fd5`, trace constant string-key arguments at direct internal calls in `src/backend/wasmgc/program/receiver-layout.ts` and an adjacent helper. Require the exact ordinary search target. Treat call-site evidence as a hint only. Check actual identities at runtime whenever static evidence is incomplete. Keep unsupported sites untouched. No source names or key spellings in the optimization.
2. In `receiver-layout-bodies.ts` and the helper lowering, keep own and inherited evidence distinct. Reuse the promoted receiver's existing retirement mechanism. Validate live descriptors, tombstones and the actual prototype. Preserve the original search on uncertainty, including receiver or key mismatch. Never cache absence on a mutable prototype without invalidation. Do not retain values or cross effect boundaries with unguarded assumptions.
3. Exercise hits and ordinary continuations in compiled fixtures, including own shadowing, inherited methods, redefinition, deletion, accessor reentry, replacement and prototype mutation. Check the original consumer's flags and value reads. Include a negative control for mismatched keys.
4. Compare the standalone parser against the same main, a duplicate control, the historical direct artifact and V8. Check raw and optimized ASTs, tokens, APIs, targeted test262 outcomes and JS-host bytes. Record compiler, load, init, harness, cold and warm times and module size independently. Measure the combined path with the compact first-bucket proof. Keep reusable simplifications when they enable a verified consumer even if their isolated timing is small.
