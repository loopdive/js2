---
id: 7891
title: "Move the prepared frame types and frame defaults out of async/ into a kind-neutral home"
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
depends_on: [7873]
related: [7886]
---

# Move the prepared frame types and frame defaults out of `async/` into a kind-neutral home

Layering debt left by #7873 (B2c-1), lead decision 2026-12-06. The kind-neutral `src/runtime/wasmgc/frame/` modules
import from `src/runtime/wasmgc/async/`:
- `prepared-frame-dispatch.ts` imports `defaultSpillInstr` from `async/frame-defaults.ts`;
- `prepared-frame-dispatch.ts` and `prepared-generator-frame-engine.ts` import the frame types from
  `async/prepared-async-frame-types.ts`. These include the common resources, `PreparedFrameYield` and
  `PreparedGeneratorFrameResources`.

So the generic layer depends on the async one, the inversion the #7873 seam exists to remove.

## Why it was not done in #7873

- The types that `frame/` needs are about 110 of that file's 167 lines, and the file has 12 importers. Moving them is
  well over the 80-line churn limit the lead set for #7873.
- `async/frame-defaults.ts` is an entry of the active native-runtime layer in `scripts/compiler-boundaries.json`.
  Removing its path from that layer's entry list fails `check-compiler-boundaries` with `activation-demoted`.

## Implementation Plan

To be detailed when picked up (measure first):
- Move the kind-neutral frame types into `frame/` (for example `frame/prepared-frame-types.ts`). `async/` keeps only
  the Promise-specific types and imports the rest from `frame/`. Update the 12 importers directly; do not leave
  re-exports, unless an importer is outside the runtime layer.
- For `frame-defaults.ts`, choose one of two and say why:
  - move it, and update the layer's `entries` and the compiler-boundaries policy in the same change, if that is
    allowed without `activation-demoted`;
  - keep a re-export shim at the old path.

**Acceptance:**
- No import from `runtime/wasmgc/frame/` into `runtime/wasmgc/async/`.
- `check:import-cycles` does not grow. `check-compiler-boundaries --mode inventory` passes.
- Async output byte-identical: #7872's and #7873's engine-output pins, and `check:prepared-bytes`.
- No `loc-budget-allow`.
