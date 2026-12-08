---
id: 7858
title: "Native resumable frames in the standalone Prepared program, with non-scalar IR types"
status: blocked
sprint: Backlog
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: async-functions
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
depends_on: [3527]
related: [7850, 3527, 7870]
---

# Native resumable frames in the standalone Prepared program, with non-scalar IR types

Child of [#7848](./7848-ir-standalone-native-generators.md). **Blocked** by lead decision, 2026-12-06.

## Decision

The frame wiring this issue was opened for moves into #7850 (child B of [#7848](./7848-ir-standalone-native-generators.md), now split into #7850 and
#7872–#7874). Generators are its
only user today; a separate kind-neutral issue would be a one-user abstraction. #7850 builds the wiring in the
module where it will be shared, with no speculative async hooks. This issue stays open for the async side and is
unblocked when #3527 lands the pieces below.

## Measurement: async yield is 0 rows

All local runs on main `e4855be1`, 2026-12-06, through the CI chunk runner (`tests/test262-chunk-dynamic.test.ts`,
`TEST262_COMPILER_PATH=ir TEST262_TARGET=standalone TEST262_ORACLE_MODE=honest`).

- **Nightly.** Run 47597937260 "Test262 Sharded", head `aabc9132`, 2026-12-06, IR standalone measurement, 48,735
  rows: **0** rows stop on a native async frame gap. 1,438 non-pass rows use an async function and no async generator;
  they stop earlier: `.then(...)` on externref 256, closure return annotation 216, `ClassExpression` 108, module
  binding typed storage about 300, class method producers 159, the presentation refusal 79.
- **Probe.** The 56 rows of the #7848 presentation bucket that declare only async functions, with non-exported async
  declarations admitted as `slots: "none"` (`ir-program-presentation.ts`, `ordinary`):

  | Run | compile_error | First stops |
  |---|---|---|
  | base | 56 | presentation refusal 56 |
  | probe | 56 | unresolved parameter contract 35; `returns Promise<any>, which has no Prepared result contract` 12; closures and `.then` the rest |

  No row reaches the frame.
- **Typed TS probe** through the Prepared entry (`src/test262/test262-prepared-entry.ts`, admission on): `async
  f(x: number)` and `async f(s: string)` reach the frame and fail with 8 gaps: `async frames do not support
  wasmgc:standalone` (`prepared-async-frame-layout.ts`, `authenticatedRuntime`), and 7 native Promise inventory gaps
  (`program-native-async-resources.ts`): runtime configuration, producer declarations (two), source-carrier
  association, dispatch evidence, construction contracts, composition.

## Blockers (all on the #3527 side)

1. Parameter contracts for untyped async declarations (dynamic parameters).
2. A Prepared result contract for `Promise<any>` and other non-numeric Promise results.
3. The native Promise inventory: the 7 gaps above.

When they land: re-measure with the same method, then wire async through the native frame #7850 provides.

Binding obligation (from #7886's plan, finding 8, 2026-12-06): native async frames share `bindNativeFrame` with
generators. So the consumer that admits them must bind the `number.box`, `number.unbox` and `async.value.undefined`
bridges to the lane's own `__box_number`, `__unbox_number` and `__js_undefined`, and add the lane demands for them, as
#7874 does for generators.

## Side finding

A called async function with an array local makes the Prepared compile **throw** (`call f resultType externref
contradicts the module-declared result f64`) instead of refusing. The trigger is the array, not the `await`. Filed as
[#7870](./7870-prepared-async-array-local-call-throws.md).
