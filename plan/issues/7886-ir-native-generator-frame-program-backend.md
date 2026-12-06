---
id: 7886
title: "Native generator frame: program and backend layers (B2c-2)"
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
depends_on: [7872]
# #7873 (B2c-1, runtime layer) is a dependency too; it moves to depends_on once its issue file has landed on main
# with its implementation.
related: [7850, 7873, 7874, 7858, 3527]
---

# Native generator frame: program and backend layers (B2c-2)

Child B2c-2 of [#7848](./7848-ir-standalone-native-generators.md). The lead split B2c on 2026-12-06: #7873 (B2c-1)
is the runtime layer, meaning the frame dispatch seam and the generator engine. This issue is the program and
backend layers on top of it.

## Scope

- `frameLayout` gains a generator kind, the same 5-field prefix with no `result` field. `withResultField` adds the
  result field back for the async planners.
- `authenticatedRuntime` and `primary` take the plan kind. `primary` stops rejecting generators
  (`prepared-async-frame-layout.ts:147`).
- `frameMachinery` and `reservePreparedFrameLayout` take a table of helper functions instead of hard-coding three.
  The provider-checked bridge closure moves to a shared module.
- New siblings: the generator frame plan `program/prepared-native-generator-frame-plan.ts` and the backend resource.
  The native fill becomes one shared `bindNativeFrame`.
- The async frame adapter splits into a shared IR-to-frame mapping plus one emitter per kind.
- The native `dynamic` frame carrier moves here from #7874 (lead decision, 2026-12-06), so that the planner is tested
  on real source plans. Today B2a types resume values `dynamic` and `frameLayout` refuses them.

The detailed design, the byte-identity pins (synthetic async plans for the adapter rewrite, plus source-owned host and
native pins), the tests and the risks are in #7873's plan file, section "Design for #7886 (B2c-2)". They move here
when this issue is picked up.

## Acceptance

- Async output byte-identical. Proved by:
  - #7872's engine-output pins;
  - #7873's source-owned pins;
  - this issue's adapter pins, taken on base.

  `byte-diff-corpus` does not reach frames.
- The planner and resource are tested on the real source plan `function* g(a: number) { yield a; return a; }`.
- `check:prepared-bytes` identical; gc byte-identical; acorn M1/M2 unchanged.
- Size (estimate): about +410 net source lines. If the `dynamic` carrier (about +150) pushes it well past ~600, it
  becomes its own PR and the lead is told first.
