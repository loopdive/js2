---
id: 7873
title: "Native generator frame: layout kind, frame plan, backend resource and engine"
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
# #7850 (B2a, PR pending) is a dependency too; it moves to depends_on once its issue file is on main.
related: [7850, 7872, 7874]
---

# Native generator frame: layout kind, frame plan, backend resource and engine

Child B2c of [#7848](./7848-ir-standalone-native-generators.md). The #7850 split, lead decision 2026-12-06. It
needs #7850 (generator plan contract) and #7872 (dispatch split).

## Scope

- `frameLayout` gains a generator kind: the same 5-field prefix and no `result` field.
- `authenticatedRuntime` accepts `funcKind: "generator"` in native mode.
- A new `program/prepared-native-generator-frame-plan.ts`, sibling of `prepared-native-async-frame-plan.ts` with the
  same file shape.
- A new `backend/wasmgc/resources/prepared-native-generator-frame.ts`, sibling of `prepared-native-async-frame.ts`.
- The kind-neutral frame dispatch, extracted from the async engine, with the per-kind seam: state cell (frame field 0
  for async, a local for the generator), parameter offset, and a narrow input instead of `PreparedFrameResources`.
  #7872 deliberately left this to B2c, so the seam has two users from the start (lead decision, 2026-12-06).
- A generator engine on that dispatch: resume `(frame, i32 mode, externref sent) → (externref value, i32 done)`,
  plus the re-entrancy guard, `COMPLETED`, and `return`/`throw` modes. The full design is in #7850's plan.

## Acceptance

- Executed tests on `tests/helpers/native-prepared-frame-kernel.ts`:
  - laziness, `next(v)` values, and `return(v)` and `throw(e)` at start, mid-body and after completion;
  - re-entrancy `TypeError`, a parameter-initialiser throw at the factory, and zero imports.
- The async engine output stays byte-identical: the engine-output pinning test of #7872
  (`tests/issue-7872-prepared-frame-emission.test.ts`, 6 fixtures, host and native) is reused unchanged, and the
  generator fixtures are added to the same harness.
- `check:prepared-bytes` identical; gc byte-identical; acorn M1/M2 unchanged.
- Code quality: no generator copy of `FrameDeclarations`, `FrameOperations` or the state arms.
