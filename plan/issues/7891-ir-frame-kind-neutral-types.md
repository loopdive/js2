---
id: 7891
title: "Move the kind-neutral frame types, defaults, generator emitter and adapter mapping out of the async/ folders"
status: ready
sprint: Backlog
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: runtime
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
depends_on: [7873, 7892]
# #7886 adds two items to the scope (lead, 2026-12-06); it is not listed in depends_on until its issue file is on main.
related: [7886]
---

# Move the kind-neutral frame types, defaults, generator emitter and adapter mapping out of the `async/` folders

Layering debt left by #7873 (B2c-1), lead decision 2026-12-06. The kind-neutral `src/runtime/wasmgc/frame/` modules
import from `src/runtime/wasmgc/async/`: `prepared-frame-dispatch.ts` and `prepared-generator-frame-engine.ts` import
the frame types from `async/prepared-async-frame-types.ts`. These include the common resources, `PreparedFrameYield`
and `PreparedGeneratorFrameResources`.

`defaultSpillInstr` already moved in #7873: it lives in `frame/frame-defaults.ts`, and `async/frame-defaults.ts` is a
re-export kept at its path for the activated native-runtime layer entry. Only the types remain.

So the generic layer depends on the async one, the inversion the #7873 seam exists to remove.

**Widened by #7886 (lead decision, 2026-12-06).** #7886 adds two more kind-neutral items under an `async/` path:

- `emitPreparedIrGeneratorFrame`, the generator emitter, in `backend/wasmgc/async/prepared-async-frame-adapter.ts`,
  next to the shared IR → frame mapping;
- `PreparedIrFrameMapping` in `runtime/wasmgc/async/prepared-async-frame-types.ts`.

The adapter file cannot simply move. The `held-b-unreferenced-functions` evidence (`scripts/compiler-boundaries.json`)
binds `sameType` and `emitPreparedIrAsyncFrame` to it through the move chain, so moving the mapping needs a `moves`
entry. That is why this issue runs after #7892: those moves then get the pinned-moves review.

## Why it was not done in #7873

- The types that `frame/` needs are about 110 of that file's 167 lines, and the file has 12 importers. Moving them is
  well over the 80-line churn limit the lead set for #7873.

## Implementation Plan

To be detailed when picked up (measure first):
- Move the kind-neutral frame types into `frame/` (for example `frame/prepared-frame-types.ts`). `async/` keeps only
  the Promise-specific types and imports the rest from `frame/`. Update the 12 importers directly; do not leave
  re-exports, unless an importer is outside the runtime layer.
- Move the shared IR → frame mapping and the generator emitter out of `backend/wasmgc/async/` into a kind-neutral
  backend module. Add a reviewed `symbols` move for `sameType` (#7892's marker), and leave `emitPreparedIrAsyncFrame`
  at its path.

**Acceptance:**
- No file under `runtime/wasmgc/frame/` imports from `runtime/wasmgc/async/`.
- No kind-neutral or generator code remains under `backend/wasmgc/async/`. The held-B record stays intact, with
  `expectedCount` 10.
- The `async/frame-defaults.ts` re-export is removed together with its native-runtime layer entry.
  `src/codegen/frame-core.ts:24` can import `frame/frame-defaults.js` directly.
- `check:import-cycles` does not grow. `check-compiler-boundaries --mode inventory` passes.
- Async output byte-identical: #7872's and #7873's engine-output pins, and `check:prepared-bytes`.
- No `loc-budget-allow`.
