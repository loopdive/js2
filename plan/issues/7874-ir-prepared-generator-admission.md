---
id: 7874
title: "Admit native generators into the standalone Prepared program"
status: ready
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
depends_on: [7873]
# #7852 (retire the IR eager buffer) lands first; it has no issue file yet, so it is listed here, not in depends_on.
related: [7850, 7852, 7858, 7873]
---

# Admit native generators into the standalone Prepared program

Child B2d of [#7848](./7848-ir-standalone-native-generators.md). The #7850 split, lead decision 2026-12-06. It
carries the frame wiring folded in from [#7858](./7858-ir-native-frames-standalone-prepared.md). #7852 lands first,
so this issue deletes nothing.

## Scope

- `program/async-frame-setup.ts` picks host or native per owner. A standalone generator owner takes the native
  generator frame plan. A standalone async owner keeps its current refusal, with no async hook.
- The runtime attachment accepts generator owners: `runtime/intrinsic-preparation.ts` (it now throws for a plan
  owner that is not `funcKind=async`) and `runtime/async-attachment.ts`.
- Dynamic frame values stay a symbolic carrier in `src/ir/program` and are resolved to the standalone dynamic ref in
  the backend at reservation, checked to be nullable with a default.
- `abort-bodies.ts` excludes a lowered generator owner: an abort happens on the first resume, not at the call.
- from-ast lowers generators only under a lowering option set by the host-free lanes (the `generatorSelectionOption`
  pattern). gc keeps `refuseIrGenerator` and stays byte-identical. Option 1 (refuse on gc at select too, and delete
  `refuseIrGenerator`) replaces this if the owner approves a gc change; that question is with the owner.
- Shape refusals: `body-shape-rejected` in the Prepared producer (`runtime-program-producers.ts`).

## Acceptance

- End-to-end Prepared tests on standalone, written as `.mjs` files with untyped parameters and top-level code. An
  exported sync generator compiles and runs: the factory returns, and the body does not run before the first resume.
- Re-run the 150-row sample (seed 7850) with the #7848 (a) probe: the 32 rows that stop on the generator-body wall no
  longer stop on `env.__gen_create_buffer`. Report their next first stops.
- `check:prepared-bytes` identical; gc byte-identical; acorn M1/M2 unchanged.
