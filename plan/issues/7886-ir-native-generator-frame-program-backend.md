---
id: 7886
title: "Native generator frame: program and backend layers (B2c-2)"
status: done
sprint: current
created: 2026-12-06
updated: 2026-12-06
completed: 2026-12-06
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
related: [7850, 7873, 7874, 7858, 3527]
import-cycles-allow:
  - backend->ir: 120 # 2026-12-06 (#7886): the one new edge is the generator resource -> its planner, which is real: like the async resource (precedent #3527's grant), it re-runs the plan check before publishing. FRAME_AUXILIARIES lives in src/shared/contracts, the shared binder takes over the async resource's plan-comparison and attachment edges, and the adapter reaches the new core helpers through async-attachment. Approved by the lead 2026-12-06.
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
- The generator suspension profile accepts the lane's `externref` dynamic carrier: native standalone legalizes
  `dynamic` to `externref` before the producer (Implementation Plan, finding 1). There is no `dynamic` frame carrier.

The design, the byte-identity pins, the tests and the risks are in the Implementation Plan below.

## Acceptance

- Async output byte-identical. Proved by:
  - #7872's engine-output pins;
  - #7873's source-owned pins;
  - this issue's adapter pins, taken on base.

  `byte-diff-corpus` does not reach frames.
- The planner and resource are tested on a source plan with a synthetic ABI,
  `function* g(a: number) { yield a; return a; }` (Implementation Plan, Tests).
- `check:prepared-bytes` identical; gc byte-identical; acorn M1/M2 unchanged.
- Size (estimate): about +270 net source lines (Implementation Plan, Size), under the ~600 line limit.

## Implementation Plan

Head `700bb7c1` (#7850 B2a + #7873 B2c-1, main merged), 2026-12-06. Every line reference is on that head. **M** =
measured (probed or run on this head), **R** = read in the source, **E** = estimate. Probes live in `.tmp/` (not
committed): `probe-7886-a.test.ts` through `probe-7886-d.test.ts`.

This plan supersedes #7873's section "Design for #7886 (B2c-2)" where the two differ. **Lead decision, 2026-12-06:
the carrier is dropped (finding 1).** Revision 3 (2026-12-06) applies the re-review's text fixes.

**Revision 2 (2026-12-06)** answers the review that returned NOT-READY:

| Item | Resolution |
|---|---|
| B1 | Invariant stated and read (finding 8); the binder is #7874's. Test case added, synthetic because from-ast refuses `const x = yield a` (probe d) |
| B2 | The source case is labelled "source plan, synthetic ABI" (Tests) |
| B3 | The `control` fixture gains every constant arm and both void-call arms (Byte identity) |
| B4 | One core table, read by the profiles and the planners |
| B5 | Recorded as a #7874 dependency; no plan row (risk 8) |
| B6 | Covered by finding 1's limit and risk 1 |

### Findings

1. **The native `dynamic` frame carrier is not needed (M). #7873's design assumes the wrong carrier.** #7873 and
   #7850 ("Dynamic frame values") say that standalone lowers `dynamic` to a typed ref (`lower-generic.ts:4372-4381`).
   That holds only for the ordinary pipeline in fast mode (`integration.ts:7261,8292`, `ctx.fast`), which never builds
   a frame. On the Prepared standalone lane, the dynamic carrier is the raw `externref`:
   - the lane's resolver returns it (`source-dynamic-contracts.ts:596`, #7354 T);
   - the dynamic-value legalization (`program/dynamic-value-legalization.ts:7-12,407-423`) rewrites every `dynamic`
     type to `CARRIER = externref` (`program/dynamic-value-types.ts:11`);
   - it does so right after from-ast (`program-source-units.ts:242`), before any async or generator producer runs
     (`runtime-program-producers.ts:77`).

   Probe a: `function* g(a: number) { yield a; return a; }`, legalized as the lane does. The `gen.start`/`gen.yield`
   results become `externref`. The generator producer then **refuses** the function (returns `null`), because
   `isResumeCarrier` (`async-linear-prepare.ts:338-340`, used at `:423` and `:477`) accepts only `f64` or untagged
   `dynamic`. Without legalization, the plan's values are `0: f64, 1: dynamic, 2: dynamic`, which is #7873's
   finding 1. No real program produces that shape.

   So the real-source plan has `externref` resume values, and `frameLayout(…, "native")` already accepts them (probe b,
   variant "carrier": `ok`). The `dynamic` carrier would serve a plan shape that only a test that skips legalization
   can build. **Replacement:** the generator suspension profile accepts the `externref` carrier as a resume and
   completion carrier (about +8 lines, E). The async profile does not change. No symbolic `native-dynamic` type, no
   `ext ↔ dynamic` conversion and no backend resolution: about −150 lines (E) against #7873's estimate.

   **The limit (R, M).** The legalization runs only on the native dynamic lane: when `!nativeDynamicLane(policy)`,
   `legalizeSourceDynamicValues` returns the functions unchanged (`source-dynamic-contracts.ts:901`). There, `dynamic`
   survives, and the producer **plans** it, because `isResumeCarrier` accepts untagged `dynamic` (probe a: the
   unlegalized plan has `dynamic` resume values). So the refusal on any other Prepared target is not at the producer.
   It comes later:
   - off the host target, at `planHostAsyncDynamicUnits` (`program/host-async-dynamic.ts:70-75`), which also reads
     the plan's values (`:25`);
   - at the native planner, `frameLayout` (`prepared-async-frame-layout.ts:121-124`, probe b);
   - on the host target, at the planner kind check this plan adds to `authenticatedRuntime`. No host generator planner
     exists.

   A future JS-environment generator (#6708) would need a `dynamic` frame carrier again.
2. **Risk 1 of #7873 is moot (M, R).** A sent value enters the resume as `externref`, and the resume value's type is
   `externref`. `FrameOperations.convert` plans no row when both kinds are the same
   (`prepared-async-frame-operations.ts:45`), and the adapter emits nothing then (`prepared-async-frame-adapter.ts:87`).
   There is no cast and no classifying helper. Soundness rests on the legalization's admitted-value invariant
   (`dynamic-value-legalization.ts:15-21`): a value sent by compiled code (#7851) is already a carrier value. A test
   that sends a raw JS number does not send a carrier value: a body operation that reads it as a number would trap.
   The tests send only kernel-made values.
3. **The refusals between from-ast and the planner (M where probed, R otherwise).** For
   `function* g(a: number) { yield a; return a; }` on wasmgc standalone, in pipeline order:

   | # | Where | What happens | Owner | How known |
   |---|---|---|---|---|
   | 1 | `from-ast.ts:2060` | `refuseIrGenerator`: no lane sets `lowersGeneratorFunctions` (`generator-selection.ts:37-39`). `prepareWholeIrProgram` stops here with `imported-call-planning-unsupported … env.__gen_create_buffer` | #7874 | M (probe c, typed and untyped sources) |
   | 2 | legalization (`program-source-units.ts:242`) | `gen.*` results become `externref`; nothing refuses | none | M (probe a) |
   | 3 | `async-linear-prepare.ts:477` (`isResumeCarrier` `:338-340`) | the generator producer refuses the `externref` resume value | **#7886** (finding 1) | M (probe a) |
   | 4 | `runtime-program-producers.ts:52-63` | never calls the generator producer: a generator without a plan passes as a regular function | #7874 | R |
   | 5 | `runtime/intrinsic-preparation.ts:811-813` | throws for a plan owner that is not `funcKind=async` | #7874 | R |
   | 6 | `program-abi-contracts.ts:101`, `program/callable-results.ts:11`, `program/validation.ts:376-377` | no generator ABI, Promise results, `contradictory Promise contract` | #7874 | R |
   | 7 | `program/host-async-dynamic.ts:70-75` | not reached: no `dynamic` survives legalization | none | R |
   | 8 | `program/async-frame-setup.ts:63` | plans host frames only | #7874 | R |
   | 9 | `prepared-async-frame-layout.ts:73` | `authenticatedRuntime`: `fn.funcKind !== "async"` → `unsupported async state graph or handlers` | **#7886** | M (probe b) |
   | 10 | `prepared-async-frame-layout.ts:121-124` | `frameLayout`: `value 1 requires an unsupported scalar/domain mapping` with `dynamic`; **passes** with the `externref` carrier | none after finding 1 | M (probe b) |
   | 11 | `prepared-async-frame-layout.ts:147` | `primary`: `contract.promise` against the generator ABI → `not the exact Promise signature`. With the promise dropped from the entry and an absence check, it passes | **#7886** | M (probe b) |
   | 12 | `prepared-async-frame-operations.ts:186` | `states()`: `start suspend in an async frame` (via `awaitedOperand`) | **#7886** | M (probe b) |

   Rows 9, 11 and 12 are the only refusals between a legalized real plan and the planner. Each probe step runs on its
   own, so a later refusal is not hidden by an earlier one. In probe b the attachment is built by
   `RuntimeManifestBuilder` and `createPreparedIrAsyncRuntime` and accepts the plan: the providers are
   `native.promise.number.bridge` and `native.value.undefined`, both `native-managed`.

4. **The adapter's `sameType` and `emitPreparedIrAsyncFrame` are held evidence (R).** The
   `held-b-unreferenced-functions` record (`scripts/compiler-boundaries.json:2160-2180`) binds both symbols to
   `src/codegen/prepared-async-frame-adapter.ts`. Its one move leads to
   `backend/wasmgc/async/prepared-async-frame-adapter.ts` (`:2058-2061`). Moving either symbol out of that file is
   `evidence-symbol-missing`: the same break #7873 hit. A new `moves` entry is a reviewed policy change (#7892). So the
   shared mapping stays in that file, together with `sameType`. #7873's design proposed a new module; that departs here.
5. **The role list is hard-coded three times, and #7873's design relied on object key order (R).** The three rows sit
   in `frameMachinery` (`prepared-async-frame-declarations.ts:129-133`), `reservePreparedFrameLayout`
   (`resources/prepared-frame-layout.ts:38-40`) and the program consumer (`ir/program-consumer.ts:1355`, missed by
   #7873's design). Reserving "each row of `plan.auxiliaries` in order" makes the bytes depend on object key order. One
   ordered table, read by all three, removes that dependency.
6. **The native resource duplicates its own Promise field mapping (R).** `reservePreparedNativeAsyncFrame`
   (`prepared-native-async-frame.ts:71-74`) and `fillPreparedNativeAsyncFrame` (`:182-185`) each map `native-promise`
   to the Promise ref. The planner adds a third remap of the result field (`prepared-native-async-frame-plan.ts:46-48`).
7. **Pins are green on this head (M).** `issue-7872-prepared-frame-emission` and `issue-7873-prepared-frame-pins`:
   16/16 pass, 2026-12-06.
8. **Outbound values: the frame and the body code use two families that must agree (R, review B1).**
   - The frame boxes and unboxes numbers and makes `undefined` through the async providers `promise.number.bridge`
     and `value.undefined`, as native bridges `number.box`, `number.unbox` and `async.value.undefined`
     (`prepared-native-async-frame-plan.ts:33`).
   - Body code reads the same values through the lane intrinsics: `js.number.box` (`dynamic-value-legalization.ts:241`),
     `js.value.undefined` (`:312,479`) and `js.value.is_number` (`dynamic-value-kinds.ts:56`).

   **Invariant:** each frame bridge is bound to the same function, or to the same type and global, as its lane
   intrinsic:

   | Frame bridge | Lane intrinsic | Shared function, type or global |
   |---|---|---|
   | `number.box` | `js.number.box` | `__box_number` (`native-values.ts:277-280`), which allocates the one `boxedNumber` struct |
   | `number.unbox` | `js.number.unbox` | `__unbox_number` (`:281-284`) |
   | (none) | `js.value.is_number` | `__typeof_number` (`:285`): `ref.test` of that same struct (`number-bodies.ts:163-164`) |
   | `async.value.undefined` | `js.value.undefined` | `__js_undefined` (`native-dynamic-values.ts:126,341-345`), which reads `values.globals.undefined`, the global `native-values.ts:276` initialises |

   On the lane side this holds by construction: one `fillNativeValueResources` call (`native-values.ts:237`) fills all three number functions from
   one `boxedNumber` reservation.

   On the frame side nothing binds the bridges in production today. The native async providers are `native-managed`
   with no symbol (`async-providers.ts:234-235`). The caller passes `d.bridges` (`prepared-native-async-frame.ts:96-100`),
   and only the test kernels do so (`native-prepared-frame-kernel.ts:226-231`, filled with the same `number-bodies.ts`
   builders).

   So the invariant is an obligation on the binder, #7874's consumer: pass the lane's `__box_number`,
   `__unbox_number` and `__js_undefined` reservations as the bridges.

   Those lane functions are reserved only on demand:
   - `__js_undefined` only when a body uses `js.value.undefined` (`native-dynamic-values.ts:103`);
   - `__box_number` and its siblings only with a numeric use (`native-string-values.ts:358-371`).

   So the frame's bridge roles must add demands for those lane functions. Otherwise a generator whose body has no such
   use would get a second copy of them. This is recorded in #7874's file.

   Native async frames have the same obligation and no owner yet, because `bindNativeFrame` is shared. It is noted in
   #7858, the issue that would admit them.

   The kernel "outbound" case (Tests) checks only the engine path. Its kernel shares one box struct by construction,
   so it cannot catch a production mismatch. The end-to-end `typeof` test in #7874 is what protects the invariant.

### Target structure

Each new module gets a `clean` row in `scripts/compiler-boundaries.json`: layer `ir-program` for `src/ir/program/`,
`backend-wasmgc` for `src/backend/wasmgc/`.

**Core and producer**

| Module | Change | Reuses / removes |
|---|---|---|
| `ir/core/async-plan.ts` | `PLAN_FUNC_KIND = { "async-function": "async", generator: "generator" } as const`, next to the plan kinds: the one pairing of plan kind and `funcKind`. `planSuspendOperand(kind, term, refuse)` next to `awaitedOperand` (`:153-158`): for `async-function` it is `awaitedOperand`; for `generator` it refuses an await and otherwise returns `suspendOperand` (`:138-147`), which is `undefined` for a start suspend | `awaitedOperand` stays: `codegen/ir-async-frame.ts:342` (gc) still uses it. The table is read by the producer profiles (next row), by layout `:73` and by adapter `:47`. #7874 then uses it at `intrinsic-preparation.ts:812` |
| `ir/async-linear-prepare.ts` (`SuspensionProfile` `:80-87`) | Review B4: the profile's `funcKind` member is replaced by `kind: IrAsyncPlan["kind"]`. The entry check (`:410`) reads `PLAN_FUNC_KIND[profile.kind]`. Each `contract` returns `kind: profile.kind` instead of its own literal (`:93`, `:112`), so the profiles (`:89-116`) no longer pair the two kinds a second time. New member `resumeCarrier(type)`, read at `:423` and `:477` instead of `isResumeCarrier`: `ASYNC_SUSPENSION` passes `isResumeCarrier` (async bytes unchanged), and `GENERATOR_SUSPENSION` (`:103-116`) also accepts the lane's `externref` carrier | One kind table instead of two. Replaces the whole `dynamic` carrier (finding 1) |

**Program layer (`src/ir/program/`)**

| Module | Change | Reuses / removes |
|---|---|---|
| `prepared-async-frame-layout.ts` (159) | `authenticatedRuntime(input, mode, kind = "async-function")`: `:73` becomes `runtime.plan.kind !== kind \|\| fn.funcKind !== PLAN_FUNC_KIND[kind]`, so the async planners also refuse a generator plan. `primary(input, runtime, mode)` `:147`: for an async plan it compares `contract.promise` with the ABI, as today. For a generator it requires `contract.promise === undefined`, an absence check only: #7874 adds the authenticated generator ABI. Async gap texts unchanged. `frameLayout` (`:93-130`) returns `{fields, values}`. New `withResultField(layout, type)` (`:127-128`, moved) appends the result field with the type each async planner passes: `ext` for host, `{kind: "native-promise"}` for native | Removes the native result-field remap (`prepared-native-async-frame-plan.ts:46-48`) |
| `prepared-async-frame-declarations.ts` (174) | `FRAME_AUXILIARIES`: an ordered row table per plan kind, `{key, role, params, results}`, with a `"frame"` marker for the frame ref. Async: `resume [frame]→[]`, `fulfillStep "fulfill" [ext, ext]→[ext]`, `rejectStep "reject" [ext, ext]→[ext]`. Generator: `resume [frame, i32, ext]→[ext, i32]`. `frameMachinery(declarations, fields, kind)` builds `auxiliaries` from the rows in array order (`:124-133`). The callbacks branch (`:134-173`) is untouched | One role table instead of three hard-coded lists (finding 5). Async declaration order is unchanged |
| `prepared-async-frame-operations.ts` (208) | `:184-190` calls `planSuspendOperand(this.runtime.plan.kind, …)`. A start suspend converts nothing; a yield converts its operand to `ext` like an await | One suspend arm for both kinds. `convert` (`:44-55`) unchanged |
| **new** `prepared-native-frame-bridges.ts` | `nativeFrameBridges(runtime)` → `{bridge, bridges}`: the provider-checked closure from `prepared-native-async-frame-plan.ts:31-43`, moved verbatim | The generator plan would otherwise copy it |
| `prepared-native-async-frame-plan.ts` (76) | Uses `nativeFrameBridges`, `withResultField(layout, native-promise)` and `frameMachinery(…, "async-function")` | 76 → about 62 (E) |
| **new** `prepared-native-generator-frame-plan.ts` | `planPreparedNativeGeneratorFrame(input)`, in the same file shape as its async sibling: `authenticatedRuntime(input, "native", "generator")`, `primary`, `frameLayout`, `nativeFrameBridges`, `FrameOperations` plus `operations.undefined()` always (the engine requires the helper, `prepared-generator-frame-engine.ts:41`), and `frameMachinery(…, "generator")`. It uses the same `FrameGap` → `unsupported` envelope, with `feature: "prepared-native-generator-frame"` | About 60 (E) |
| `prepared-async-frame-contracts.ts` (141) | `PreparedNativeGeneratorFramePlan`: the native plan without `resultField`, with `kind: "native-generator"` and `auxiliaries: {resume}`, plus its outcome type | No `native-dynamic` type (finding 1) |

**Backend layer (`src/backend/wasmgc/`)**

| Module | Change | Reuses / removes |
|---|---|---|
| `resources/prepared-frame-layout.ts` (43) | `reservePreparedFrameLayout(tx, plan, entry, kind)` reserves the rows of `FRAME_AUXILIARIES[kind]` in table order (`:38-40` hard-codes three) and returns `PreparedFrameReservations<K>` = `{frame, entry} & Record<K, FunctionReservation>`. `PreparedAsyncFrameReservations` (`prepared-async-frame.ts:26-32`) becomes its async instance | Same allocation order for async |
| `ir/program-consumer.ts:1355` | Iterates the async row keys from the table | Third hard-coded list removed |
| **new** `resources/native-frame-resources.ts` | `bindNativeFrame(tx, reserved, owner, common, replan, expectedFields)`, the kind-neutral half of `fillPreparedNativeAsyncFrame` (`prepared-native-async-frame.ts:166-231`). It holds the runtime check (`:175-176`), `assertAccepted`, `NativeFrameBindings`, the bridge and call binding (`:95-110`), the frame struct, the tag and the bridge and call association check (from `retainAssociations` `:130-163`). It also holds `assertCurrent` with a per-kind `replan` (`:186-195`), the support-ref `value` and `primary(role)` mapping (`:196-203`), and the conversion and undefined mapping (`:217-227`). It returns the common resources plus the IR mapping (`values`, `callTargets`, `callSignatures`) | Removes the copy a generator sibling would need (about 70 lines, E) |
| `resources/prepared-native-async-frame.ts` (238) | Keeps the Promise dependencies, `retainAssociations` for the Promise tokens, the reaction layout check and the Promise runtime binding (`:111-127`), and calls `bindNativeFrame`. One `promiseFields(plan, promise)` helper serves both `:71-74` and `:182-185` | 238 → about 165 (E); finding 6's duplicate is removed |
| **new** `resources/prepared-native-generator-frame.ts` | `reservePreparedNativeGeneratorFrame(tx, input, entry)` and `fillPreparedNativeGeneratorFrame(tx, reserved, d)`. `d` is `{tag, typeError: {construct, message}, bridges, calls, assertAccepted}`, with no Promise, reaction or queue. It fills `entry` and `resume` only; there is no funcref declaration, because it has no callbacks | About 90 (E) |
| `async/prepared-async-frame-adapter.ts` (297) | Stays the home of the shared mapping and keeps `sameType` (finding 4). `emitPreparedIrAsyncFrame` (`:30-297`, 268 lines) is cut by concern into module functions: owner and graph check (`:38-53`), value mapping (`:55-99`), instruction lowering (`:100-176`), state mapping (`:178-268`) and mapping guard (`:269-292`). Each is parameterised by `suspend(term, get)`, which builds the kind's suspend payload through `planSuspendOperand`. `emitPreparedIrAsyncFrame` keeps its name, its checks (`:46-53`) and `emitPreparedFrame` (`:293`). New `emitPreparedIrGeneratorFrame(fn, runtime, resources)` builds `{yielded?}` payloads and calls `emitPreparedGeneratorFrame` | No function over about 90 lines (E); the file is about 320 (E). Its `async/` path is debt: see risk 6 |
| `runtime/wasmgc/async/prepared-async-frame-types.ts` (167) | `PreparedIrFrameMapping {values, callTargets, callSignatures}`. `PreparedIrAsyncFrameResources` (`:157-162`) = `PreparedFrameResources & PreparedIrFrameMapping`, with the same shape. New `PreparedIrGeneratorFrameResources` = `PreparedGeneratorFrameResources & PreparedIrFrameMapping` | +8 (E). #7891 moves it with the other kind-neutral types |

### Byte identity for async

Before the first `src` edit, take the adapter pins on base `700bb7c1`, as #7873 did. They are needed because no real
source reaches the adapter's `updates`/`goto`/`branch` mapping (#7873 finding 5), and no native source reaches a
state-body call.

- Move `adapterFixture` (`tests/issue-3527-prepared-frame-runtime.test.ts:317-460`) into
  `tests/helpers/prepared-frame-emission-fixtures.ts`, unchanged, and import it back. Add a `control` mode: the
  five-state shape of `async-prepare-ir.ts:254-320`, with scalar parameters. It has a `goto`, a `branch` on an `i32`
  value, a loop-carried `updates` row, an `await` and an undefined `resolve`.

  Review B3: the split moves the instruction lowering (`prepared-async-frame-adapter.ts:110-176`), so the mode also
  reaches every arm there, each with its own result value:
  - one constant of each kind: `f64`, `f32`, `i64`, `i32`, `bool`, `null` and `undefined` (`:113-157`);
  - a call whose result is kept (`:170-173`);
  - a discarded call to a one-result target, which emits `drop` (`:174`);
  - a call to a zero-result target with `result: null`.

  No existing pin reaches all of these (R). The `adapterFixture` modes `f32`, `i64`, `undefined` and `discard` reach
  four of them, but only in executed tests, not in pins.
- `adapter-host-control`: that plan through `emitPreparedIrAsyncFrame` on the host harness.
- `adapter-native-control`: the same IR plan through `emitPreparedIrAsyncFrame` with the native kernel's synthetic
  resources (`native-prepared-frame-kernel.ts:126-191`) plus the call map.
- A new record `preparedFrameAdapterFixtures`, pinned in a new `tests/issue-7886-prepared-frame-pins.test.ts` with
  hashes taken on base. The #7872 and #7873 pin tests stay unchanged, with their exact fixture sets.

The #7873 source pins (`native-source-*`, `host-source-*`) carry the planner, `frameMachinery`, the reservation order
and the native resource. The generator pins (`generator-yield`, `generator-control`) carry the engine, which #7886 does
not touch. The PR body shows `git diff --color-moved=dimmed-zebra` for every moved block.

### Tests

- `tests/helpers/native-generator-frame-input.ts` builds the planner input from a source **plan** with a **synthetic
  ABI** (review B2). The plan is real; the ABI and the call into the legalization are not the Prepared path's:
  1. `lowerFunctionAstToIr` with `generatorLoweringOption(true)`;
  2. `legalizeDynamicValues`, the function the lane calls (`source-dynamic-contracts.ts:954`), called directly;
  3. `prepareLinearSuspendingIrFunction(…, GENERATOR_SUSPENSION)`;
  4. the attachment from `RuntimeManifestBuilder` + `createPreparedIrAsyncRuntime` (M, probe b).

  The ABI entries come from the standalone program `export async function run(seed:number)…`, with the owner taken
  from it and `promise` dropped from its entry (M, probe b: `primary` then passes the absence check). It is not
  `generatorAbi`.

  The helper cannot be built on `lowerSourceUnit` and `legalize` (`program-source-units.ts:242`) in #7886: that path
  sets no generator lowering option, so from-ast refuses every generator first (M, probe c). #7874 sets the option
  and replaces the helper with `prepareWholeIrProgram`, which also supplies the real ABI.
- The generator kernel (`tests/helpers/native-generator-frame-kernel.ts`) gains a source mode: planner →
  `reserve`/`fillPreparedNativeGeneratorFrame`. Its bridges and its lane operations share one set of functions, as
  finding 8 requires:
  - one `$box_number_struct` reservation, filled with the `number-bodies.ts` builders that `native-values.ts:277-285`
    uses: `box`, `unbox` and `typeof-number`;
  - one undefined global, read by both the `async.value.undefined` bridge and the kernel's `js.value.undefined` body,
    as `__js_undefined` does.

  It exports `box`, `unbox`, `isNumber` and `undefined`.
- `tests/issue-7886-native-generator-frame.test.ts`, zero imports in every executed case:

| Case | Expected |
|---|---|
| source plan, synthetic ABI | `function* g(a: number) { yield a; return a; }` through the planner and the resource. `run(7)`, then `next()` → `(v₁, 0)` with `unbox(v₁) = 7`, then `next(box(3))` → `(v₂, 1)` with `unbox(v₂) = 7`, then `next()` → `(undefined, 1)`. The plan's values are `f64, externref, externref` |
| outbound (review B1), synthetic | The source `const x = yield a; return typeof x === "number" ? x + 1 : 0` is refused by from-ast today: `unsupported expression kind YieldExpression` (M, probe d). So it is an `IrGeneratorPlan` of the shape the producer would emit. State 2 calls a kernel helper built from the lane's `typeof-number` and `unbox` bodies on the resume value. Checks: `isNumber(v₁) = 1` for the frame-boxed yield; `next(box(5))` → `6`; `next(undefined())` → `0`. **This checks the engine path only.** The kernel shares one box struct and one undefined global by construction, so the case cannot catch a production mismatch. The end-to-end `typeof` test in #7874 protects the invariant (finding 8) |
| synthetic | A generator `IrGeneratorPlan` with a `branch` and a live spill of `f64`, `i32` and `externref`, through the planner and the resource |
| refusals | An async planner given a generator plan gaps at `authenticatedRuntime`. The generator planner given an async plan gaps there too. A generator primary entry that carries a `promise` gaps |
| other targets (finding 1's limit) | An unlegalized generator plan (`dynamic` resume values, the shape every target except native standalone keeps) still plans at the producer. `planPreparedNativeGeneratorFrame` refuses it with `value 1 requires an unsupported scalar/domain mapping`, and `planPreparedHostAsyncFrame` refuses it at `authenticatedRuntime` |
| producer (A1 pin) | In `issue-7850-generator-producer.test.ts`: `function* g(a: number) { yield a; return a; }`, legalized by `legalizeDynamicValues`, plans with `externref` resume values. The same source without legalization plans with `dynamic`. The async profile still refuses an `externref` await result. #7874 turns the first into a `prepareWholeIrProgram` test once the option is set |

What the carrier pins cover, and what they do not:
- Both the producer pin and the source-plan case call `legalizeDynamicValues` directly. If the Prepared path stopped
  legalizing, at `source-dynamic-contracts.ts:901` or `program-source-units.ts:242`, these tests would stay green.
  Production would still refuse safely: the native planner refuses a `dynamic` value at `frameLayout`, and the
  other-targets case pins that.
- On the host target, the other-targets case pins the new kind check in `authenticatedRuntime`. It does not pin the
  surviving `dynamic`: host mode maps `dynamic` to `externref`.

### Size (all E; budgets: 300 lines per function, 1,500 per file)

| Unit | `src` net |
|---|---|
| core and producer (`PLAN_FUNC_KIND`, `planSuspendOperand`, profile member) | about +20 |
| program layer (layout, declarations table, operations, bridges, generator plan, contracts) | about +105 |
| backend layer: generator resource about +90, adapter split and generator emitter about +23, shared `native-frame-resources.ts` and the mapping type about +8 (moves net out), frame layout and role table about +19 | about +140 |
| native `dynamic` carrier | **0: dropped** (finding 1; #7873's estimate was about +150) |
| **#7886 `src`** | **about +270 net** (about 500 changed, with moves); **tests about +520** (revision 2 adds the outbound, other-target and constant-arm cases) |

That is well under ~600, so nothing splits off. No function or file comes near a budget, so no grant is expected.

### Acceptance criteria

Correctness:

- The source-plan case (synthetic ABI) and the outbound case execute through the planner and the resource, with zero
  imports.
- Async byte identity:
  - #7872's 6 pins, unchanged;
  - #7873's 8 pins, unchanged;
  - the 2 adapter pins, taken on base `700bb7c1`.
- These tests keep their main results, and the error texts they assert do not change:
  - `issue-3527-native-frame-{execution,resolution,plan}`;
  - `issue-3527-prepared-frame-{runtime,import-boundary}`;
  - `issue-3518-prepared-async-frame-plan`;
  - `issue-7139-native-frame-runtime`;
  - `issue-3518-compiler-boundaries`;
  - `issue-3518-program-codec-replay`;
  - `issue-7850-generator-{plan,producer}`;
  - `issue-7873-generator-frame`.
- `check:prepared-bytes` is identical (it reaches no frame, #7879). gc `byte-diff-corpus --corpus sample` is
  identical: gc never sets the lowering option, so the generator profile never runs there. Acorn M1/M2 is unchanged.
- No test262 yield is claimed: probe c shows `from-ast.ts:2060` stops every generator first.

Code quality:

- No `native-dynamic` type or `dynamic` conversion anywhere.
- One role table read by `frameMachinery`, `reservePreparedFrameLayout` and the consumer. One `nativeFrameBridges`.
  One `bindNativeFrame`. One IR → frame mapping with two thin emitters. One `promiseFields`. Grep check: no second copy
  of the bridge closure, the call binding or the conversion mapping.
- Every new module is under 150 lines and every function under 90 (E). No budget grants.
- `check:import-cycles` does not grow. `check:compiler-boundaries` (new rows, held-B record intact) and
  `check:dead-exports` are green.
- An adversarial review (CLAUDE.md IR rule 2) is recorded in the PR body.

### Risks and open questions

| # | Item | Status |
|---|---|---|
| 1 | **Carrier dropped** (lead, 2026-12-06, provisional). The limit: only native standalone legalizes. When `!nativeDynamicLane(policy)` (`source-dynamic-contracts.ts:901`), `dynamic` survives. A generator on any other Prepared target plans at the producer and then refuses at `host-async-dynamic.ts:70-75` or at the frame planner; the "other targets" test pins the planner refusals. A future JS-environment generator (#6708) needs the carrier again. #7874's file is updated: no dynamic frame values are needed | Measured (probes a, b); limit read |
| 2 | Sent-value soundness rests on the carrier invariant (finding 2). Kernel tests send only kernel-made values | Read |
| 3 | The binding order in `bindNativeFrame` could change type interning (`native-frame-bindings.ts:46`, #7873 risk 2). Every signature bound in the fill is already interned by its reservation, so no new type is expected. The `native-source-*` pins catch a drift | Read |
| 4 | The adapter must keep `sameType` and `emitPreparedIrAsyncFrame` in its file (finding 4) | Read |
| 5 | `async-linear-prepare.ts`, the frame planners and the adapter belong to the #1373b/#3527 lanes. Post the profile member and the role table on #7526 before the PR | Not done |
| 6 | Layering debt: a generator emitter in `backend/wasmgc/async/`, and `PreparedIrFrameMapping` in `runtime/wasmgc/async/`. Both are added to #7891's scope, ordered after #7892 so the moves get the pinned-moves review (lead, 2026-12-06) | Recorded in #7891 |
| 7 | `primary` checks only that the generator entry has no Promise; the generator ABI is authenticated in #7874 (its "Corrections" list) | Recorded |
| 8 | Review B5: no plan row or runtime intent declares the re-entrancy `TypeError`, while async declares its Promise dependencies. No `TypeError` runtime provider exists to declare it against. The precedent, closure invocation, demands its `TypeError` and its literal at program level (`native-string-values.ts:436`), not as an intent. So #7886 adds no plan row. The resource checks only the signature `(externref) → externref` (`NativeFrameBindings.function`, `native-frame-bindings.ts:44-48`). #7874 authenticates the identity: it demands the literal and `newTypeError` per admitted generator owner and passes those reservations | Recorded in #7874 |
| 9 | Finding 8's invariant has no production binder until #7874. Until then only the kernel test holds it | Recorded in #7874 |

## Implementation notes (2026-12-06)

Implemented on `24ed2677` (#7850 + #7873 + this plan). The adapter pins were taken on that head, before the first
`src` edit (commit `test(#7886): adapter control pins taken on base 24ed2677`), not on `700bb7c1`: the src the plan
measured is unchanged between the two.

**Byte identity (measured).** All 16 frame pins are identical, base vs head: #7872's 6, #7873's 8 and the 2 new
adapter pins (`adapter-host-control`, `adapter-native-control`). `scripts/prepared-byte-identity.mts` prints the same
806 lines on base and head.

**What changed against the plan, and why:**

- **Import cycles grow by 1** (`twoWayDirEdges[backend->ir]` 119 → 120, granted above; the largest SCC and the
  two-way directory pairs do not change). The plan's "does not grow" is not reachable: the new generator resource
  must call its new planner to re-check the plan before publishing, as the async resource does. Everything else is
  cut: `FRAME_AUXILIARIES`, a plain wasm-signature table, lives in `src/shared/contracts/frame-auxiliaries.ts`
  (the `FrameAuxiliaries`/`FrameAuxiliaryKey` types stay in `prepared-async-frame-declarations.ts`); the adapter
  reaches `PLAN_FUNC_KIND` and `planSuspendOperand` through `ir/runtime/async-attachment.ts`, which already
  re-exports `awaitedOperand` for it; and `bindNativeFrame` takes over the async resource's `data.ts` and
  `async-attachment.ts` edges.
- **`bindNativeFrame(tx, reserved, owner, d, { kind, replan, fields })`.** The kind's three inputs are grouped:
  the plan kind (it iterates `FRAME_AUXILIARIES[kind]`, as `reservePreparedFrameLayout` does), its planner and its
  reserved fields (a function of the plan). It returns the bound common resources plus `functions` (entry and
  auxiliaries) and a `publish(output)` that re-checks and fills every frame function, so neither resource repeats
  the fill loop. The async resource checks its Promise tokens through a wrapped `assertAccepted`; the shared check
  covers the tag, the bridges and the calls. `fail` is shared by both resources.
- **One planner core for all three frame planners** (lead, 2026-12-06). `planFrame(input, recipe)`
  (`program/prepared-frame-planning.ts`, which also holds the native bridge closure the plan put in
  `prepared-native-frame-bridges.ts`) runs the native callbacks refusal, `authenticatedRuntime`, `primary`, the
  layout, the declarations, the bridge resolver, `FrameOperations.states()`, an optional `extend(operations)` hook and
  `frameMachinery`, and returns the shared plan rows as a plain object. A recipe is `{ mode, kind, layout, resolve,
  extend? }`. The host planner keeps only its resolver (the capability imports), its mode and its callbacks; the
  native async planner only the result field; the generator planner only the forced undefined (its `extend`). Host
  error texts are unchanged. Both native planners and the resources take `PreparedNativeFrameInput` from the
  contracts.
- **One frame-ref mapping.** `frameValType(type, frame, binding)` (`resources/prepared-frame-layout.ts`) maps the
  frame's support ref to its reserved struct, refusing a ref to any other frame, for both the reservation and
  `bindNativeFrame`. Every frame module, IR, backend and runtime, imports the one `ext` that
  `shared/contracts/frame-auxiliaries.ts` exports (five local copies folded).
- **Plan rows from the resolver.** A recipe's resolver returns its own plan rows (`bridges` for native, `imports` for
  host), which `planFrame` adds to the shared rows. `ResolverRows`, derived from the keys of `sharedFrameRows`, makes a
  resolver row that names a shared row a compile error. `bindOperations` binds
  the bridges (one signature table) and calls; `bindNativeFrame` is 56 lines.
- **One operation mapping for host and native frames** (delta reviews of `ae62e959` and `006851a0`).
  `mapFrameOperations(plan, call, bridge)` (`resources/prepared-frame-operations.ts`) maps the calls, conversions and
  undefined source onto bound functions for both binders, replacing the host binder's copy. The row shapes are one
  pair of contracts types, `FrameConversionRow<B>` and `FrameUndefinedSource<B>`, used by the host and native plans, the IR
  `FrameOperations` and the mapping; the kept kinds are derived from them, and a `Record` over `FrameBridge["kind"]`
  makes a new bridge kind a compile error.
- **One planner envelope.** `frameOutcome(input, feature, plan)` (layout module) turns a `FrameGap` into the
  `unsupported` outcome for all three planners; the host planner's copy is folded in. The outcome types are one
  generic `PreparedFrameOutcome<P, F>` in the contracts.
- **The producer profile** is generic, `SuspensionProfile<K>`, with `contract` a method that returns `kind: this.kind`.
  A mapped `PlanContracts` type keeps the default profile's contract the union of both headers.
- **The adapter's suspend parameter** is `suspend(term, edge)`: it completes the shared suspend edge with the kind's
  payload, so no cast is needed. The async emitter keeps `awaitedOperand` (the async arm of `planSuspendOperand`).
- **`primary`** labels its gap by kind: async texts are unchanged; a generator gets "primary callable ABI is not the
  exact generator signature".
- **Operations' foreign-cause gap** now reads `<cause> suspend in a frame of plan kind <kind>`. It is unreachable
  (the verifier in `authenticatedRuntime` refuses a foreign cause first) and no test asserts it.
- **Tests.** The control fixture is its own function over the shared `adapterRuntime`/`adapterFunction` builders
  (extracted from `adapterFixture`), since it shares no plan with the other modes. It needs a native kernel frame with
  scalar fields and callees: `nativePreparedFrameKernel` gained an optional synthetic layout and a pre-emitted
  `publish` output; without them its output is unchanged (#7872 pins). The outbound case's callee is the donor
  program's `helper` row, retyped to `(externref) → f64` in the synthetic ABI. The async-profile pin checks
  `ASYNC_SUSPENSION.resumeCarrier(externref)` directly. The host "other targets" case attaches a `host-wasmgc`
  runtime, so the planner's kind check is what refuses. Two cases pin the plan-kind check itself: a generator owner
  carrying an async plan, and an async owner carrying a generator plan. Deleting `runtime.plan.kind !== kind` from
  `authenticatedRuntime` fails both (measured).

**Size (measured against `24ed2677`, `src`, files merged from main excluded).** **+483 net**, against
the +270 estimate. The lead accepted +423 on 2026-12-06, with no gate grant; the shared operation mapping (delta review) took it to +460, accepted 2026-12-07; the re-review's type and module fixes add 29 more (+489, accepted 2026-12-07), and the third review's host row types remove 6. Per module:

| Module | Net | Why |
|---|---|---|
| `backend/wasmgc/resources/native-frame-resources.ts` (new) | +191 | The shared native binder: owner, runtime and association checks, operation binding, function binding, publish |
| `ir/program/prepared-frame-planning.ts` (new) | +117 | One planner core for host, native async and generator frames, the native bridge resolver, and `ResolverRows` |
| `backend/wasmgc/async/prepared-async-frame-adapter.ts` | +71 | Split into owner, value, instruction, state and guard functions, plus the generator emitter |
| `backend/wasmgc/resources/prepared-native-generator-frame.ts` (new) | +61 | The generator resource: reserve and fill, with the re-entrancy TypeError binding |
| `ir/program/prepared-async-frame-layout.ts` | +41 | `frameOutcome` (one planner envelope), `withResultField`, the plan-kind check, the generator `primary` |
| `ir/program/prepared-native-generator-frame-plan.ts` (new) | +29 | The generator planner: its recipe and the forced undefined |
| `ir/program/prepared-async-frame-contracts.ts` | +19 | The generic outcome type, the generator plan type, `PreparedNativeFrameInput`, the shared row types (host and native plans both use them) |
| `shared/contracts/frame-auxiliaries.ts` (new) | +19 | The one role table and `ext`, below IR, backend and runtime |
| `backend/wasmgc/resources/prepared-frame-layout.ts` | +17 | The generic reservation over the role table, and `frameValType` |
| `backend/wasmgc/resources/prepared-frame-operations.ts` (new) | +50 | `mapFrameOperations` for the host and native binders |
| `ir/core/async-plan.ts` | +17 | `PLAN_FUNC_KIND` and `planSuspendOperand` |
| `ir/program/prepared-async-frame-declarations.ts` | +9 | `frameMachinery` reads the role table; the auxiliary key types |
| `ir/async-linear-prepare.ts` | +6 | The generic profile, `resumeCarrier` |
| `runtime/wasmgc/async/prepared-async-frame-types.ts` | +2 | `PreparedIrFrameMapping` and the generator resources type |
| `ir/program-consumer.ts` | +1 | The consumer reads the role table |
| `ir/runtime/async-attachment.ts` | 0 | Re-exports the two core helpers for the adapter |
| `ir/program/prepared-async-frame-operations.ts` | +1 | One suspend arm for both kinds |
| `backend/wasmgc/resources/prepared-async-frame.ts` | −12 | Its reservations type is the generic one; its operation mapping is the shared one |
| `ir/program/prepared-async-frame-plan.ts` | −16 | The host planner keeps only its resolver, mode and callbacks |
| `ir/program/prepared-native-async-frame-plan.ts` | −42 | The native async planner keeps only its recipe and result field |
| `backend/wasmgc/resources/prepared-native-async-frame.ts` | −98 | The shared binder took its kind-neutral half |

The adapter is 368 lines with no function over 90; `bindNativeFrame` is 56. No LOC or function budget grant. Tests:
+962 / −212, +750 net.

**Not run:** gc `byte-diff-corpus --corpus sample` and acorn M1/M2 (they need a second compiler tree and the
test262 inputs). gc never sets the generator lowering option; the shared async producer and planners keep their
outputs (the pins and `check:prepared-bytes` above). `issue-3518-program-codec-replay` fails the same 4 tests on base
and head.

**Pre-existing failures.** This PR does not touch `tests/issue-3527-prepared-async-any-carrier.test.ts` or
`tests/issue-3527-prepared-promise-parameter.test.ts`. Their 13 failures ("retains a dynamic type after
legalization") occur identically on main `c25effc6`; #7853 tracks them.

**Open for the lead:** risk 5 (post the profile member and the role table on #7526 before the PR).
