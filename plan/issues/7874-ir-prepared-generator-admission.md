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
depends_on: [7886]
# #7852 (retire the IR eager buffer) lands first; it has no issue file yet, so it is listed here, not in depends_on.
related: [7850, 7852, 7858, 7873, 7886]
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
- Dynamic frame values: none needed. On native standalone the Prepared path legalizes `dynamic` to `externref` before
  the producer (#7886's plan), and #7874 wires the producer after legalization.
- The re-entrancy `TypeError` message: demand the literal "Generator is already running" next to "Value is not
  callable" (`backend/wasmgc/program/native-string-values.ts:436`). Bind it with `requireNativeStringLiteral`, as
  `native-invocation.ts:588` does, and pass it with the native-errors `newTypeError` to the generator frame resource
  as `typeError: {construct, message}` (#7873).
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

## Corrections from #7873's plan (2026-12-06)

The #7873 plan review read these on head `18ae4124`. They correct #7850's shared design, so B2d starts from this
list.

- **`primary()` does not authenticate a generator ABI.** `program/prepared-async-frame-layout.ts:147` compares
  `contract.promise` with `runtime.plan.abi`. #7886 changes it to an absence check for a generator (`contract.promise
  === undefined`). Nothing then authenticates the generator ABI against the callable contract. B2d decides whether
  the callable contract carries the generator ABI (next item) and makes `primary` compare it.
- **The callable contract has no generator ABI.** `src/ir/program-abi-contracts.ts:101` sets `promise` for
  `async-function` plans only.
- **Validation rejects a generator owner.** `program/validation.ts:376-377` requires a Promise contract on every
  `asyncPlan` owner, so a generator owner fails as `contradictory Promise contract`.
- **The callable results.** `program/callable-results.ts:11` maps only `funcKind === "async"` to the Promise
  results. A generator factory returns `externref`.
- **The runtime attachment.** `runtime/intrinsic-preparation.ts:812` throws for a plan owner that is not
  `funcKind=async`. Use #7886's `PLAN_FUNC_KIND` table there.
- **The adapter split is #7886's.** `backend/wasmgc/async/prepared-async-frame-adapter.ts` takes the Promise-specific
  resources (`:53`) and calls `emitPreparedFrame` (`:293`). #7886 splits it into a shared IR → frame-plan mapping
  and one emitter per kind; B2d calls `emitPreparedIrGeneratorFrame` through the generator resource.
- **Gc byte identity does not cover frames.** Frames run only under `runPreparedIrPipelinePresentation`, whose only
  caller is `src/test262/test262-prepared-entry.ts:609`. The source pins of #7873 and #7886 carry frame byte
  identity.
- Real async sources with `if` or a loop around `await` are refused by the producer today (probe in #7873's plan); this
  is a yield gap, to be measured once B2d lands.

## Obligations from #7886's plan (2026-12-06)

- **One value representation across the frame and the body (#7886 finding 8).** When the consumer fills a native
  generator frame, it passes the lane's own reservations as the frame bridges:
  - `number.box` → `__box_number`;
  - `number.unbox` → `__unbox_number`;
  - `async.value.undefined` → `__js_undefined`.

  These are the reservations `native-values.ts` and `native-dynamic-values.ts` fill for `js.number.box`,
  `js.number.unbox` and `js.value.undefined`. Body code tests a value with `js.value.is_number` (`ref.test` of the one
  `boxedNumber` struct) and compares against the one undefined global. A second box or undefined source would break
  both.

  The lane reserves those functions only on demand:
  - `__js_undefined` only when a body uses `js.value.undefined` (`native-dynamic-values.ts:103`);
  - `__box_number` and its siblings only with a numeric use (`native-string-values.ts:358-371`).

  So the frame's bridge roles must add demands for those lane functions. A generator whose body has no such use then
  still gets the one lane copy, never a second.

  **Required end-to-end test:** a frame-yielded number reaches `typeof … === "number"` in compiled code. #7886's kernel
  "outbound" case checks only the engine path, because its kernel shares one box struct by construction. This test is
  what protects the invariant.
- **The re-entrancy `TypeError` is authenticated here (#7886 risk 8).** #7886 adds no plan row for it and checks only
  the signature. Per admitted generator owner, B2d:
  - demands the literal and the native-errors `newTypeError`, as closure invocation does
    (`native-string-values.ts:436`);
  - passes exactly those reservations as `typeError: {construct, message}`.
- **The producer runs after legalization.** On native standalone the generator profile sees `externref` resume values,
  which #7886's profile accepts. A real-source producer test that #7886 pins by calling `legalizeDynamicValues`
  directly becomes a `prepareWholeIrProgram` test here.
- **The generator ABI.** #7886's planner input uses a synthetic ABI: an async `run` entry with `promise` dropped. B2d
  supplies `generatorAbi` through the callable contract, and `primary` authenticates it (first item of the corrections
  above).
