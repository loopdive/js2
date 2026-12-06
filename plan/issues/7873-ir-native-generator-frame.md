---
id: 7873
title: "Native generator frame: layout kind, frame plan, backend resource and engine"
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
- `check:prepared-bytes` identical; gc byte-identical; acorn M1/M2 unchanged.
- Code quality: no generator copy of `FrameDeclarations`, `FrameOperations` or the state arms.

## Implementation Plan

Head `18ae4124` (#7850 B2a merged with #7872 B2b), 2026-12-06. Every line reference is on that head. **M** = measured
(read in the source or probed on this head), **E** = estimate.

### Findings that change #7850's shared design

1. **Every source generator plan gaps in the native layout today (M, probe).** Probe (`.tmp/probe-7873.test.ts`,
   not committed): `function* g(a: number) { yield a; return a; }` through `lowerFunctionAstToIr` with
   `generatorLoweringOption(true)` and `GENERATOR_SUSPENSION` gives states `[start, yield, resolve]` and values
   `0: f64, 1: dynamic, 2: dynamic`. Values 1 and 2 are the resume values (the ignored first `next` argument and the
   sent value of the yield), and from-ast types them `dynamic`. With a hand-built `standalone-native-wasmgc`
   attachment (`RuntimeManifestBuilder` + `createPreparedIrAsyncRuntime`, which accept the generator plan),
   `frameLayout(runtime, "native")` throws `value 1 requires an unsupported scalar/domain mapping`
   (`prepared-async-frame-layout.ts:36-48`, `:121-124`). So the frame planner cannot plan any source generator until
   the native `dynamic` carrier exists. #7850 assigns that carrier to B2d. This plan keeps it there (open question 1)
   and tests B2c's planner on synthetic generator plans whose resume values are `externref`. The verifier admits
   such plans: `tests/issue-7850-generator-plan.test.ts:51-80` builds the same shape with `DYN`, and nothing in
   `generator-plan-abi.ts` constrains the resume type.
2. **No source for the re-entrancy `TypeError` (M, read).** #7850 says a resume that finds `EXECUTING` throws a
   `TypeError`, but it names no source. Generator plans admit only the `value.undefined` and `promise.number.bridge`
   intents (`generator-plan-abi.ts:22-25`). The standalone constructor is the backend's native-errors pack
   (`backend/wasmgc/resources/native-errors.ts:37,98`, `newTypeError: (externref message) → externref`). Plan: the
   constructor is a **backend dependency of the generator frame resource**, like `promise`/`enqueue` for async
   (`prepared-native-async-frame.ts:30-44`). It is not a plan intent, so B2a's verifier is unchanged. The message
   is `ref.null extern`, which gives `new TypeError()` with no message (`error-bodies.ts:42-47`). The spec does not
   fix the message text.
3. **The adapter is not "L47 only" (M, read).** `emitPreparedIrAsyncFrame` (`backend/wasmgc/async/prepared-async-frame-adapter.ts:30-297`,
   268 lines) takes the Promise-specific `PreparedIrAsyncFrameResources`. It checks `resources.runtime.kind` (`:53`),
   maps a suspend through `awaitedOperand` (`:226-233`) and calls `emitPreparedFrame` (`:293`). It must split into a
   shared IR → frame-plan mapping and one emitter per kind (below).
4. **`primary()` rejects a generator (M, read).** `prepared-async-frame-layout.ts:147` compares `contract.promise`
   with `runtime.plan.abi`. A generator owner's callable contract has no `promise`: `program-abi-contracts.ts:101`
   sets it for `async-function` only. Two more B2d obstacles are not in #7850: `program/validation.ts:376-377`
   rejects any `asyncPlan` owner without a Promise contract, and `program/callable-results.ts:11` maps only `async`
   to the Promise results.
5. **The #7872 pins do not reach the source-owned resource path (M, read).** All six fixtures call
   `emitPreparedFrame` directly (`tests/helpers/prepared-frame-emission-fixtures.ts:236-284`).
   `reservePreparedFrameLayout`, `NativeFrameBindings`, the adapter and `fillPreparedNativeAsyncFrame` are covered by
   no byte pin, and `check:prepared-bytes` has no `async` program (#7879). B2c changes all four, so it adds base-taken
   pins for them first (see "Byte identity").
6. **A generator resume needs a trailing `unreachable` (M, read).** `buildStandardTryTable`
   (`wasm/physical/exception-control.ts:107-158`) ends in an empty-typed join block that the normal exit reaches. The
   async resume has no results, so that is valid. The generator resume returns `(externref, i32)`, so its engine
   appends `unreachable` after the shared body. That is composition in the generator engine, not a seam member.
7. **Throw is delivered at the state, not in the prologue (design change).** #7850's table completes a `throw(e)` in
   the prologue. This plan stores `mode = 2` and `error = e` in the frame instead, exactly as the async `rejectStep`
   does (`prepared-async-frame-engine.ts:299`), so the shared per-state check (`:222-233`) runs the shared `reject`.
   The observable result is the same in B2: no handlers, so the state completes and rethrows. B3 then needs no
   rework: a `throw` at a yield inside `try` must follow the suspend's `rejected` edge, which is resolved at the
   state. `return(v)` stays in the prologue, because B2 has no `finally`.

### Target structure, by module

Layering: the runtime layer (`src/runtime/wasmgc/`) emits instructions, the program layer (`src/ir/program/`)
describes the frame, and the backend layer (`src/backend/wasmgc/`) reserves and binds. Each new module gets a
`clean` row in `scripts/compiler-boundaries.json`, in the layer of its siblings.

**Runtime layer**

| Module | Change | Reuses / removes |
|---|---|---|
| `runtime/wasmgc/async/prepared-async-frame-types.ts` (147) | `PreparedFrameCommonResources` (`owner, allocator, frame, entry, resume, exceptionTag, operations, conversions, undefinedSource, assertCurrent`). `PreparedFrameResources` extends it with its current Promise members; the shape is unchanged. The suspend terminator becomes generic: `PreparedFrameSuspendEdge {kind, next, live}`, `PreparedFrameAwait extends … {awaited}` (today's shape), `PreparedFrameYield extends … {yielded?}` (absent = start). `PreparedFrameTerminator<S = PreparedFrameAwait>`, `PreparedFrameState<S>`, `PreparedFramePlan<S>`. New `PreparedGeneratorFrameResources extends Common {typeError}` and `PreparedGeneratorFrameOutput {entry, resume}` | The defaults keep every async user and the #7872 fixtures source-unchanged |
| **new** `runtime/wasmgc/frame/prepared-frame-dispatch.ts` | The kind-neutral emitter. It takes these from the async engine: `get`/`set`/`constant`, `physicalIndex`, `sameType` (`:19-28,60-62`); the generic half of `resources()` as `bindFrame(r, functions)` (`:30-54`); the plan and layout checks of `preflightPreparedFrame` as `preflightFramePlan` (`:66-72`) and `preflightFrameLayout(plan, r, trailing)` (`:98-153`); the helpers, locals, `operation()`, `hydrate`/`spill`, state arms, loop and `try_table` of `emitPreparedFrame` (`:165-288`); the frame construction loop of `entryBody` (`:333-345`) as `newFrame(plan, r, frame, slots)`; and the compare of `assertAllocatorUnchanged` (`:363-372`) | Removes what a generator engine would otherwise copy (about 180 lines, E) |
| `runtime/wasmgc/async/prepared-async-frame-engine.ts` (461) | Keeps the Promise parts: Promise `resources()`, its preflight (carrier, aliasing, host callbacks), `promiseFrameKind` (the seam implementation), `entryBody`, `step`, `suspendHost`, `suspendNative` | 461 → about 290 lines (E) |
| **new** `runtime/wasmgc/frame/prepared-generator-frame-engine.ts` | `emitPreparedGeneratorFrame(plan, r)`: its preflight (no trailing field, `undefinedSource` must be a helper, `entry ≠ resume`), `generatorFrameKind`, the factory body, then `[...dispatch.body, unreachable]` | Lives in `frame/`, not `async/` as #7850 proposed: a generator is not async. The async engine stays where it is, so the #3527 lane sees no file move |

**Program layer**

| Module | Change | Reuses / removes |
|---|---|---|
| `prepared-async-frame-layout.ts` (159) | `authenticatedRuntime(input, mode, kind = "async-function")`: `:73` becomes `runtime.plan.kind !== kind \|\| fn.funcKind !== FRAME_FUNC_KIND[kind]`, which also stops the async planners from accepting a generator plan. `primary` `:147`: compare `contract.promise` with the plan's ABI for `async-function` and with `undefined` for a generator. `frameLayout` (`:93-130`) returns `{fields, values}` without the result field. New `withResultField(layout)` (`:127-128` moved) is called by both async planners | One `FRAME_FUNC_KIND` table instead of three `funcKind !== "async"` literals (`:73`, adapter `:47`, and for B2d `intrinsic-preparation.ts:812`) |
| `prepared-async-frame-declarations.ts` (174) | `frameMachinery(declarations, fields, auxiliaries)`. The `auxiliaries` table is `{key: {role, params, results}}`, with a `"frame"` marker for the frame reference. It is iterated in insertion order, so the async declaration order (resume, fulfill, reject) is unchanged. `PROMISE_FRAME_AUXILIARIES` holds today's rows (`:129-133`); `GENERATOR_FRAME_AUXILIARIES` holds `{resume: [frame, i32, externref] → [externref, i32]}` | The callbacks branch (`:134-173`) is untouched |
| `prepared-async-frame-operations.ts` (208) | `:184-190`: `suspendOperand(term)` converts to `externref` when defined; a start suspend converts nothing. The verifier (`verifySuspendCauses`, `generator-plan-abi.ts:43-63`) already rejects a cause the plan kind does not admit, so `awaitedOperand` would only repeat that check here | One suspend arm for both kinds |
| **new** `prepared-native-frame-bridges.ts` | `nativeFrameBridges(runtime)` → `{bridge, bridges}`: the provider-checked closure `prepared-native-async-frame-plan.ts:31-43`, moved | The generator plan would otherwise copy it |
| `prepared-native-async-frame-plan.ts` (76) | Uses `nativeFrameBridges`, `withResultField` and `PROMISE_FRAME_AUXILIARIES` | −10 lines (E) |
| **new** `prepared-native-generator-frame-plan.ts` | `planPreparedNativeGeneratorFrame(input)`. Same file shape as the async sibling: `authenticatedRuntime(…, "native", "generator")`, `primary`, `frameLayout`, `FrameOperations`, `operations.undefined()` always (a generator always completes with `undefined`), `frameMachinery(…, GENERATOR_FRAME_AUXILIARIES)`, the `FrameGap` → `unsupported` envelope with `feature: "prepared-native-generator-frame"` | About 65 lines (E) |
| `prepared-async-frame-contracts.ts` (141) | `PreparedNativeGeneratorFramePlan`: the native plan without `resultField`, with `auxiliaries: {resume}` | |

**Backend layer**

| Module | Change | Reuses / removes |
|---|---|---|
| `resources/prepared-frame-layout.ts` (43) | `reservePreparedFrameLayout` reserves each row of `plan.auxiliaries` in order (`:38-40` hard-codes three) and returns `PreparedFrameReservations<K>` | Same allocation order for async |
| **new** `resources/native-frame-resources.ts` | `bindNativeFrame(...)`: the kind-neutral body of `fillPreparedNativeAsyncFrame` (`prepared-native-async-frame.ts:171-231`: owner and runtime checks, `NativeFrameBindings`, bridge and call binding `:95-110`, the replan and layout `assertCurrent`, `primary(role)`, conversion and undefined mapping). It returns the common IR resources and `assertCurrent` | Removes the copy a generator sibling would need (about 60 lines, E) |
| `resources/prepared-native-async-frame.ts` (238) | Keeps the Promise dependencies, `retainAssociations` and the Promise runtime binding, and calls `bindNativeFrame` | 238 → about 170 lines (E) |
| **new** `resources/prepared-native-generator-frame.ts` | `reservePreparedNativeGeneratorFrame(tx, input, entry)` and `fillPreparedNativeGeneratorFrame(tx, reserved, d)`. `d` is `{tag, typeError, bridges, calls, assertAccepted}`: no promise, reaction or queue | About 90 lines (E) |
| `async/prepared-async-frame-adapter.ts` (297) | Split. `preparedFramePlanFromIr(fn, runtime, resources, suspend)` holds the shared mapping. `suspend(term)` is the kind's payload: async `{awaited}` with `awaitedOperand`, generator `{yielded?}` with `suspendOperand`. The 268-line function is also cut by concern (value mapping `:55-99`, instruction lowering `:100-176`, state mapping `:178-268`, mapping guard `:269-292`). `emitPreparedIrAsyncFrame` keeps `:53` and calls `emitPreparedFrame`; `emitPreparedIrGeneratorFrame` calls the generator engine | No function over about 110 lines (E) |

### The seam (`runtime/wasmgc/frame/prepared-frame-dispatch.ts`)

```ts
/** What the dispatch reads from a kind's bound resources. */
interface FrameDispatchInput
  extends Pick<PreparedFrameCommonResources, "operations" | "conversions" | "undefinedSource"> {
  readonly frame: number; // bound frame type index
  readonly tag: number; // bound exception tag
  readonly call: (h: PreparedFrameFunction) => Instr; // allocator-checked `callFor(bound)`
  readonly resumeParams: 1 | 3; // (frame) | (frame, mode, sent)
}
interface FrameScope {
  readonly scratch: readonly number[];
  readonly reason: number;
}
interface FrameKind<S extends PreparedFrameSuspendEdge> {
  readonly scratch: readonly LocalDef[]; // allocated after the values, before `reason`
  bind(scope: FrameScope): {
    readonly cell: { readonly read: readonly Instr[]; write(id: number): Instr[] };
    readonly prologue: readonly Instr[]; // after parameter hydration, before the try_table
    readonly reject: readonly Instr[]; // reason is in scope.reason
    readonly catches: readonly StandardEhHandler[]; // after the shared tag catch
    suspend(term: S, e: PreparedFrameEmission, park: readonly Instr[]): void;
    resolve(value: PreparedFrameOperation, e: PreparedFrameEmission): void;
  };
}
function emitFrameDispatch<S>(
  plan: PreparedFramePlan<S>,
  input: FrameDispatchInput,
  kind: FrameKind<S>,
): Pick<WasmFunction, "locals" | "body">;
```

| Member | Async (`promiseFrameKind`), byte-identical | Generator (`generatorFrameKind`) |
|---|---|---|
| `resumeParams` | 1: `alloc` returns `locals.length` exactly as `:172-175` | 3: the values start at local 3 |
| `scratch` | `result, awaited, pending, suspended` (`:177-180`), then the dispatch adds `reason` (`:181`) | `at: i32`, then `reason` |
| `cell.read` / `write` | `[get(0), field(0)]` / `stateTo` (`:170`) | `[get(at)]` / `[constant(id), set(at)]` |
| `park` (built by the dispatch, not a member) | `[frame field 0 := next, ...spill(live)]`, equal to `:256`, because the async cell _is_ field 0 | The same frame write: a suspend must leave the resume state in the frame, never in `$at` |
| `prologue` | `[get(0), field(resultField), set(result)]`, plus `[get(result), set(pending)]` when native (`:276-281`) | `at := field0`. `at = -1` → `throw(newTypeError(null))`. `at = -2` → `throw` / `(sent, 1)` / `(undefined, 1)` by mode. `mode = 1` → `field0 := -2`, return `(sent, 1)`. Then `field1 := sent`, `field2 := mode`, `mode = 2` → `field4 := sent`, and `field0 := -1` |
| `reject` | `[get(result), get(reason), call(rt.reject), drop, return]` (`:219`) | `[field0 := -2, get(reason), throw tag]` |
| `catches` | host: the `catch_all` with `caught` (`:284-286`); native: `[]` | `[]` |
| `suspend` | `term.awaited(e)`, `set(awaited)`, then `suspendHost` / `suspendNative` with `park` (`:254-262`) | Yield: `yielded(e)`, `park`, `i32.const 0`, `return`. Start: `undefinedValue()`, `park`, `i32.const 0`, `return` |
| `resolve` | `get(result)`, `value(e)`, `call(resolveValue \| fulfill)`, `drop`, `return` (`:239-245`) | `field0 := -2`, `value(e)`, `i32.const 1`, `return` |

The shared per-state arm keeps the rejected-resume check (`:222-233`) with the throw mode constant `2` for both kinds.
`resumeValue()` keeps reading frame field 1 (`:195-197`), because the generator prologue stores `sent` there. The
factory is the generator engine's own: `newFrame(plan, r, frame, new Map())`, then `set(frame)`,
`call resume(frame, 0, null)`, two `drop`s, and `extern.convert_any` of the frame. It runs state 0 (the parameter
prologue) up to the start suspend, so a prologue throw leaves the factory. The async `entryBody` keeps its Promise
creation and passes `{resultField → get(promise)}` as the slot map.

How each obstacle from the last plan review is resolved:

- **State cell.** The `cell` member owns the per-state test and `goto`/`branch`. `park` always writes frame
  field 0, so the async bytes do not change.
- **Local numbering.** `resumeParams` offsets every allocation.
- **Promise-specific input.** The dispatch reads only `FrameDispatchInput`. `resources()` and the preflight are split
  into generic halves (`bindFrame`, `preflightFramePlan`, `preflightFrameLayout`) and a Promise remainder. The
  preflight keeps each async error message and its check order for a single defect: the `trailing` parameter
  carries `[resultField]` at the position of today's result-field check (`:105-107`). The frame tests assert one
  defect per case (M, read: 18 distinct `toThrow` texts and one pattern in the `issue-3527-*` and `7139` frame
  tests).
- **Shared `reject`.** It is one member, used by both the rejected-resume check and the tag catch, exactly as `:219`
  is used today.

### Byte identity for async

- Reuse `tests/issue-7872-prepared-frame-emission.test.ts` unchanged; its six hashes must hold.
- **Before the first `src` edit**, take base hashes (on `18ae4124`) of three source-owned modules the #7872 fixtures
  do not reach:
  - the native kernel with `input("two")` (`issue-3527-native-frame-execution.test.ts:45`);
  - the same kernel with `input("live")`;
  - one host source-owned frame through `reservePreparedAsyncFrame`/`fillPreparedAsyncFrame`.

  Add them to `tests/helpers/prepared-frame-emission-fixtures.ts` as a second record, `preparedFrameSourceFixtures`.
  Pin them in a new `tests/issue-7873-prepared-frame-pins.test.ts`, which also pins the generator fixtures (their
  hashes are taken on head, as there is no base). The #7872 test keeps `Object.keys(preparedFrameEmissionFixtures)`
  as its exact set, so a new record leaves it untouched.
- The scratch A/B: the same hash harness on base and head, plus `git diff --color-moved=dimmed-zebra` for every moved
  block in the PR body, as in #7872.

### Generator tests and the kernel

**Can `tests/helpers/native-prepared-frame-kernel.ts` host a generator frame? No (M, read).** It lacks:

- a frame without the result field (`:89-103` always adds `seed` and a Promise `result`);
- a `resume (frame, i32, externref) → (externref, i32)` (`:110`) and the absence of fulfil and reject steps (`:111-112`);
- generator resources: it builds a `PreparedFrameResources` with a native Promise runtime (`:148-191`);
- a `TypeError` constructor and test: they exist only inside `reserveFrameResolutionKernel`
  (`native-frame-resolution-kernel.ts:104,116`), which needs the Promise, reaction and queue;
- an export that JS can drive. `resume` takes `(ref $frame)`. The kernel needs a `step(gen: externref, mode, sent)`
  wrapper (`any.convert_extern`, `ref.cast`, `call resume`) and the exported tag, so a test reads a thrown payload
  with `WebAssembly.Exception.getArg`;
- test-only operations: `boom()` throws on the tag (for the parameter prologue), and `reenter(frame)` calls `resume`
  on the running frame.

Plan: move the token, handle and allocator bookkeeping (`:136-147`, `:169-190`) into a shared
`tests/helpers/prepared-frame-allocator.ts`. It reserves nothing, so the async pins hold. Then add
`tests/helpers/native-generator-frame-kernel.ts` (about 200 lines, E). It has two modes, like the async kernel:

- a synthetic `PreparedFramePlan<PreparedFrameYield>` emitted through `emitPreparedGeneratorFrame`;
- a source-owned `PreparedFrameInput` through the planner and `reserve`/`fillPreparedNativeGeneratorFrame`.

The input comes from `tests/helpers/native-generator-frame-input.ts`: a verified synthetic `IrGeneratorPlan`
(externref resume values, finding 1), an attachment from `RuntimeManifestBuilder` + `createPreparedIrAsyncRuntime`
(M, probe: both accept a generator plan), and a hand-built primary ABI entry. B2d replaces that helper with
`prepareWholeIrProgram`.

`tests/issue-7873-generator-frame.test.ts`, executed, imports `[]` asserted in every case:

| Case | Expected |
|---|---|
| laziness | The factory runs no body state: a body operation that bumps a global is not observed until the first `next` |
| `next(v)` | `next()` → `(n, 0)`; `next(v)` → `(r, 1)`; the sent value reaches the resume local, read through a body operation |
| `return(v)` at start, mid-body, after completion | `(v, 1)` each time, then `next()` → `(undefined, 1)` |
| `throw(e)` at start, mid-body | throws `e`; then `next()` → `(undefined, 1)` |
| `throw(e)` after completion | throws `e`; the state stays completed |
| re-entrancy | `reenter` inside the body → the inner resume throws a `TypeError` (`isTypeError` = 1); it escapes the outer body, which completes; then `next()` → `(undefined, 1)` |
| parameter-initialiser throw | state 0 calls `boom()` → the **factory** throws; no generator object is returned |
| source-owned | the synthetic plan through the planner and the resource: `run(7)`, then `next()` → `(7, 0)` and `(7, 1)` |
| planner refusals | an async planner given a generator plan gaps, and the generator planner given an async plan gaps |

### Size (all E; budgets: 300 lines per function, 1,500 per file)

| Unit | Estimate |
|---|---|
| `prepared-frame-dispatch.ts` | about 260 lines; `emitFrameDispatch` about 110 |
| `prepared-async-frame-engine.ts` | 461 → about 290; `emitPreparedFrame` 160 → about 60, plus `promiseFrameKind` about 45 |
| `prepared-generator-frame-engine.ts` | about 150; `generatorFrameKind` about 70 (the prologue is about 35 instructions) |
| types | 147 → about 185 |
| program layer (layout, declarations, operations, bridges, generator plan, contracts) | about +120 net |
| backend layer (frame layout, `native-frame-resources.ts`, two resource siblings, adapter) | about +130 net |
| `src` total | about +500 net; tests about +750 |

No unit comes near a budget, so no `func-budget-allow` or `loc-budget-allow` grant is expected. But about 1,250
changed lines across three layers is too much for one adversarial review. **Proposed split** (lead decision):

- **B2c-1 (#7873):** the runtime layer. The types, `prepared-frame-dispatch.ts`, the async engine on it and the
  generator engine as the seam's second user. Also the shared allocator helper, the generator kernel in synthetic
  mode, and the engine cases of the table above. The source-owned pins are taken first, though B2c-1 leaves the
  resource path untouched. About +260 `src` net and +450 tests (E). The seam has two users from its first commit,
  as the lead decided.
- **B2c-2 (new id from the allocator):** the program and backend layers. `authenticatedRuntime`/`primary`/
  `frameLayout`, `frameMachinery` auxiliaries, `nativeFrameBridges`, the generator plan sibling,
  `reservePreparedFrameLayout`, `native-frame-resources.ts`, the generator resource, the adapter split, the
  source-owned kernel mode and the planner cases. About +240 `src` net and +300 tests (E).

### Acceptance criteria

Correctness:

- Every case in the table executes in Node with zero imports.
- `tests/issue-7872-prepared-frame-emission.test.ts` is unchanged and green, and the base-taken source-owned pins hold.
- These tests keep their main results:
  - `issue-3527-native-frame-{execution,resolution,plan}`;
  - `issue-3527-prepared-frame-{runtime,import-boundary}`;
  - `issue-7139-native-frame-runtime`;
  - `issue-3518-compiler-boundaries`;
  - `issue-7850-generator-{plan,producer}`.
- `check:prepared-bytes` is identical. Note: it reaches no frame code (#7879).
- gc `byte-diff-corpus --corpus sample` is identical.
- Acorn M1/M2 is unchanged, on the same acorn run #7872 used.
- No test262 yield is expected or claimed: no lane plans a generator frame before B2d.

Code quality:

- There is no generator copy of `FrameDeclarations`, `FrameOperations`, the state arms, the locals and operation
  helpers, `hydrate`/`spill`, the preflight checks, the frame construction, the bridge closure or the native fill
  skeleton. Each exists once and is called by both kinds.
- The seam has exactly the members listed above, each with two users. Its one-user variation (the host `catch_all`)
  is data, not a branch in the dispatch.
- Every new module stays under 300 lines, every function under 120 (E). There are no budget grants.
- `check:import-cycles` and `check:compiler-boundaries` stay green, with new rows for the new modules.
- `check:dead-exports` is green.
- An adversarial review (CLAUDE.md IR rule 2) is recorded in each PR body.

### Risks and open questions

| # | Item | Status |
|---|---|---|
| 1 | Source generator plans type every resume value `dynamic`, which the native layout gaps (finding 1). Keep the native `dynamic` carrier in B2d (this plan), or move it into B2c-2 so the planner takes real source plans? A third option is a B2a producer change that types an unused resume value `externref`; it is wrong once #7851 reads sent values | **Measured** (probe); decision open |
| 2 | The `TypeError` comes from a backend dependency with a null message (finding 2). A message text needs a native string literal dependency | Read; decision open |
| 3 | `return(v)` in the prologue and `throw(e)` at the state (finding 7) deviate from #7850's table; the observable result is the same in B2 | Read; not probed |
| 4 | Async error messages for a single defect stay identical after the preflight split | Read (the tests assert one defect each); not yet run |
| 5 | `bindFrame`/`NativeFrameBindings` order: `NativeFrameBindings.function` interns a function type (`native-frame-bindings.ts:46`). Moving binding calls could change interning order and so the bytes. Guarded by the source-owned pins | Read; pins not yet taken |
| 6 | B2d obstacles found here: `validation.ts:376-377`, `callable-results.ts:11`, `intrinsic-preparation.ts:812`, `program-abi-contracts.ts:101` | Read |
| 7 | Ownership: the engine, adapter and frame files belong to the #1373b/#3527 lanes. Post the seam on #7526 before the B2c-1 PR | Not done |
| 8 | Is the 7872 pin green on this head? | **Measured**: 7/7 pass, 2026-12-06 |
