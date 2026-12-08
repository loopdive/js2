---
id: 7880
title: "Make buildNativeAwaitClassification's options depend on alwaysAsync"
status: ready
sprint: Backlog
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: runtime
language_feature: async-functions
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
related: [7872]
---

# Make `buildNativeAwaitClassification`'s options depend on `alwaysAsync`

Found by the adversarial review of #7872 (2026-12-06). `buildNativeAwaitClassification`
(`src/runtime/wasmgc/async/native-await.ts`) takes one flat options object. Three fields are read only when
`alwaysAsync` is false:
- `sentField` (L64);
- `errorField` (L78);
- `setThrowMode` (L79).

The prepared frame engine (`prepared-async-frame-engine.ts`) always passes `alwaysAsync: true`, so it must still build
and pass all three. In the review, mutating any of them changed no output byte, and `suspendNative` carried a dead
`store` parameter only to build `setThrowMode`. #7872 removed that parameter but still passes the field.

## Implementation Plan

To be detailed when picked up:
- Make the options a union discriminated by `alwaysAsync`. The three fields exist only on the `false` arm. The other
  caller, `src/codegen/async-frame.ts:2223`, decides which arm it uses.
- The prepared frame engine then stops passing them.

**Acceptance:**
- both callers' output is byte-identical: the #7872 engine-output hashes, plus `check:prepared-bytes` and gc
  `byte-diff-corpus --corpus sample`;
- no option field is read on one arm only while it is required on both.
