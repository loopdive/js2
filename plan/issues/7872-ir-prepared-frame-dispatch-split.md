---
id: 7872
title: "Split the prepared async frame engine by concern (byte-identical)"
status: in-progress
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
related: [7850, 7873, 3527]
---

# Split the prepared async frame engine by concern (byte-identical)

Child B2b of [#7848](./7848-ir-standalone-native-generators.md). Narrowed on 2026-12-06 by lead decision, after a
fresh plan review found that a per-kind seam has one user until the generator engine (B2c, #7873) exists. B2b is a
byte-identical refactor with **no seam**; B2c adds the seam together with its second user.

## Implementation Plan

Measured on main `e327ab41`, 2026-12-06.

### Where things are

- `src/runtime/wasmgc/async/prepared-async-frame-engine.ts` is 419 lines.
  - `emitPreparedFrame` (L157-419) is 263 lines. That is under the 300-line function budget, with no baseline entry.
  - Its one caller is `backend/wasmgc/async/prepared-async-frame-adapter.ts:293`.
  - The policy classes the file `clean`, `native-runtime`.
- About 160 of the 263 lines are async-only. The suspend terminator alone is about 70 lines (L248-319): a host branch
  (`resolve`/`wrap`/`react`) and a native branch (`buildNativeAwaitClassification` plus the reaction install).
- Emitter helpers inside `emitPreparedFrame` (L161-212):
  - `call`, `field`, `store`, `stateTo`;
  - the local allocator and `local(id)`;
  - `operationCall` and `operation()` (`PreparedFrameEmission`);
  - `hydrate`, `spill`.

### Change

1. **Split by concern inside the engine.** The suspend arm becomes two functions, `suspendHost` and `suspendNative`.
   Each is moved verbatim and takes the values it reads as arguments. The `reject` sequence (L214) stays one value,
   shared by the resume-mode check and the catches, as now.
2. **Move the emitter helpers verbatim** into a new `src/runtime/wasmgc/frame/prepared-frame-dispatch.ts`, with no
   new parameters and no seam. The frame index, the field and state helpers, and the local allocator stay exactly as
   they are, including field 0 as the state cell and local numbering from 1. B2c generalises them with its second
   user.
   - The module's name anticipates B2c's dispatch. If the review prefers it, the helpers stay in the engine file
     instead, and B2b is the split from step 1 alone.
   - Config: a `files` entry (`clean`, `native-runtime`) in `scripts/compiler-boundaries.json`, plus the layer
     `entries` addition the native-runtime root (`src/runtime/wasmgc`) needs.
3. **Engine-output A/B harness.** `tests/helpers/prepared-frame-emission-fixtures.ts` holds synthetic plans that
   cover every terminator kind (`resolve`, `goto`, `branch`, `suspend`), host and native. Existing fixtures do not
   reach `goto`/`branch`. A scratch script serialises `emitPreparedFrame`'s full output (`entry`, `resume`,
   `fulfillStep`, `rejectStep`) on base and head, and the outputs must be identical.
   - A committed test pins the same fixtures, with their output hashes taken on base. B2c reuses it for its own
     refactor of the arm loop.

### Byte identity

- The engine-output A/B above must show no difference, on every fixture, host and native.
- The engine tests keep their main results:
  - `issue-3527-native-frame-{execution,resolution,plan}`;
  - `issue-3527-prepared-frame-{runtime,import-boundary}`;
  - `issue-7139-native-frame-runtime`;
  - `issue-3518-compiler-boundaries`.
- `check:prepared-bytes` is identical, though it cannot reach the engine: the proving corpus has 805 programs and
  none of them uses `async`. That gap is #7879 (filed on a docs PR).
- gc `byte-diff-corpus --corpus sample` is identical, and acorn M1/M2 is unchanged.

### Acceptance (code quality)

- `emitPreparedFrame` shrinks to about 140 lines (an estimate; the PR reports the measured number).
  `suspendHost` and `suspendNative` are each under 60 lines.
- No new parameter, interface or seam. Every moved line is verbatim apart from its indentation and argument passing.
- No new import edge from `runtime/` into `ir/` or `backend/` (`check:import-cycles`).
- No `loc-budget-allow` or `func-budget-allow`.
