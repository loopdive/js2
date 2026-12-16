---
id: 7873
title: "Native generator frame engine on a kind-neutral frame dispatch (B2c-1)"
status: done
completed: 2026-12-06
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
related: [7850, 7872, 7874, 7886]
---

# Native generator frame engine on a kind-neutral frame dispatch (B2c-1)

Child B2c-1 of [#7848](./7848-ir-standalone-native-generators.md). It needs #7850 (generator plan contract) and #7872
(dispatch split).

**Split (lead decision, 2026-12-06).** B2c is two PRs:

- **#7873 (this issue), B2c-1:** the runtime layer. The kind-neutral dispatch, the async engine on it, the generator
  engine, and the engine tests.
- **#7886, B2c-2:** the program and backend layers, including the native `dynamic` frame carrier. Its design is the
  marked section "Design for #7886 (B2c-2)" below. Its issue file is filed separately.

## Scope (B2c-1)

- The kind-neutral frame dispatch, extracted from the async engine, with the per-kind seam: the state cell (frame
  field 0 for async, a local for the generator), the parameter offset, and a narrow input instead of
  `PreparedFrameResources`. #7872 deliberately left this to B2c, so the seam has two users from the start (lead
  decision, 2026-12-06).
- A generator engine on that dispatch: resume `(frame, i32 mode, externref sent) → (externref value, i32 done)`,
  plus the re-entrancy guard, `COMPLETED`, and the `return`/`throw` modes.

## Acceptance

- Executed engine tests on a generator kernel: laziness, `next(v)` values, and `return(v)` and `throw(e)` at start,
  mid-body and after completion. Also the re-entrancy `TypeError`, a parameter-initialiser throw at the factory, and
  zero imports.
- The async engine keeps its bytes: the #7872 pins, plus the source-owned pins listed below, taken on base.
- `check:prepared-bytes` identical; gc byte-identical; acorn M1/M2 unchanged.
- Code quality: no generator copy of the state arms, locals, operation helpers or preflight checks.

## Implementation Plan

Head `18ae4124` (#7850 B2a merged with #7872 B2b), 2026-12-06; this revision on `931f4610`, which changes only this
file. Every line reference is on `18ae4124`. **M** = measured (read in the source or probed on this head), **E** =
estimate.

### Findings

1. **Real source generators reach the generator engine only after #7886 (M, probe).** Probe
   (`.tmp/probe-7873.test.ts`, not committed): `function* g(a: number) { yield a; return a; }` through
   `lowerFunctionAstToIr` with `generatorLoweringOption(true)` and `GENERATOR_SUSPENSION` gives states
   `[start, yield, resolve]` and values `0: f64, 1: dynamic, 2: dynamic`. Values 1 and 2 are the resume values.
   With a `standalone-native-wasmgc` attachment from `RuntimeManifestBuilder` + `createPreparedIrAsyncRuntime` (both
   accept the plan), `frameLayout(runtime, "native")` throws `value 1 requires an unsupported scalar/domain
   mapping` (`prepared-async-frame-layout.ts:36-48`, `:121-124`). The native `dynamic` carrier is #7886's (lead
   decision A2). **So B2c-1 reaches the generator engine only through synthetic frame plans.** The PR body says so.
2. **Re-entrancy `TypeError`: the fixed message "Generator is already running" applies (M, read).** The
   native-errors constructor takes the message as its `externref` argument
   (`backend/wasmgc/resources/native-errors.ts:37,87-98`, `(externref) → externref`). It is built by
   `buildErrorConstructorBody` (`runtime/wasmgc/values/error-bodies.ts:27-58`), which reads the message from
   local 0 (`:42-47`). A constant message needs nothing new: closure invocation already does this for "Value is not
   callable". It demands the literal in `backend/wasmgc/program/native-string-values.ts:436`, binds it with
   `requireNativeStringLiteral` (`native-invocation.ts:588`), and pushes it before `call newTypeError`
   (`runtime/wasmgc/values/closure-method-body.ts:62-68`). The engine takes the message the same way the Promise
   resolution bodies take `selfResolutionStringInstrs` (`native-promises.ts:672,792`): as pre-bound instructions
   that push an `externref`. #7874 adds the literal demand and the binding.
3. **A generator resume needs a trailing `unreachable` (M, read).** `buildStandardTryTable`
   (`wasm/physical/exception-control.ts:107-158`) ends in an empty-typed join block that the normal exit reaches. The
   async resume has no results, so that is valid. The generator resume returns `(externref, i32)`, so its engine
   appends `unreachable` after the shared body. That is composition in the generator engine, not a seam member.
4. **Throw is delivered at the state, not in the prologue (design change to #7850).** #7850's table completes a
   `throw(e)` in the prologue. This plan stores `mode = 2` and `error = e` in the frame instead, exactly as the
   async `rejectStep` does (`prepared-async-frame-engine.ts:299`), so the shared per-state check (`:222-233`) runs
   the shared `reject`. The observable result is the same in B2, which has no handlers. A B3 `throw` at a yield
   inside `try` then follows the suspend's `rejected` edge at the state with no rework. `return(v)` stays in the
   prologue: that is B3 debt (risk 3).
5. **No real source reaches `goto`/`branch`/`updates` on this head (M, probe).** Probe (`.tmp/probe-7873-pins.test.ts`,
   not committed), run on both the native kernel and the host consumer:
   - `if` around an `await`, and a `for` loop that reassigns across an `await`: both stop with `async-plan
     producer cannot represent the complete body of run`.
   - The only producer of `goto`/`branch`/`updates` is `exactSequentialLoop` (`async-prepare-ir.ts:107-130,254-320`).
     It needs `fetchAllSequential(ids: number[])`, which from-ast refuses on the Prepared path: `unsupported type in
     Phase 1`.
   - A call (`return twice(a)`) and a bare `return;` plan on both lanes. The host consumer emits them. The native
     kernel refuses them: `kernel requires a genuine call-free source plan`, and `missing bridge
     async.value.undefined`.

   So the engine's `goto`/`branch` arms are pinned only by the synthetic `host-control`/`native-control` fixtures
   (#7872), and the adapter's `updates`/`goto`/`branch` mapping (`prepared-async-frame-adapter.ts:178-268`) by no
   source at all. #7886 pins that mapping with synthetic IR plans (see its design).
6. **Where the frame code runs (M, read).** The program consumer reserves and fills frames
   (`ir/program-consumer.ts:1351,1429`). It is reached only through `runPreparedIrPipelinePresentation`
   (`src/compiler.ts`), and the only caller of that is `src/test262/test262-prepared-entry.ts:609`. The
   `byte-diff-corpus` `sample` corpus compiles through `compile()` modes (`scripts/byte-diff-corpus.mts:119`), so it
   never reaches a frame. Its `prepared` corpus runs standalone, where every async owner gaps before a frame. So gc
   byte identity says nothing about frames; the pins below carry that.

### Target structure (runtime layer only)

Each new module gets a `clean` row in `scripts/compiler-boundaries.json`, layer `native-runtime`.

| Module | Change | Reuses / removes |
|---|---|---|
| `runtime/wasmgc/async/prepared-async-frame-types.ts` (147) | `PreparedFrameCommonResources`: `owner, allocator, frame, entry, resume, exceptionTag, operations, conversions, undefinedSource, assertCurrent`. `PreparedFrameResources` extends it with its current Promise members; its shape is unchanged. The suspend terminator becomes generic: `PreparedFrameSuspendEdge {kind, next, live}`; `PreparedFrameAwait extends … {awaited}` (today's shape); `PreparedFrameYield extends … {yielded?}` (absent = start). Then `PreparedFrameTerminator<S = PreparedFrameAwait>`, `PreparedFrameState<S>`, `PreparedFramePlan<S>`. New `PreparedGeneratorFrameResources extends Common { typeError: { construct: PreparedFrameFunction; message: readonly Instr[] } }` and `PreparedGeneratorFrameOutput {entry, resume}` | The defaults keep every async user, the adapter and the #7872 fixtures source-unchanged |
| **new** `runtime/wasmgc/frame/prepared-frame-dispatch.ts` | The kind-neutral emitter, taken from the async engine. `get`/`set`/`constant`, `physicalIndex` and `sameType` (`:19-28,60-62`). `bindFrame(r, functions)` = the generic half of `resources()` (`:30-54`). The plan and layout checks of `preflightPreparedFrame` as `preflightFramePlan` (`:66-72`) and `preflightFrameLayout(plan, r, trailing)` (`:98-153`). The helpers, locals, `operation()`, `hydrate`/`spill`, state arms, loop and `try_table` of `emitPreparedFrame` (`:165-288`). The frame construction loop of `entryBody` (`:333-345`) as `newFrame(plan, r, frame, slots)`. `assertEmissionUnchanged(r, before, recheck)` = the re-run, the `{frame, tag, functions}` compare and the final `assertCurrent` of `assertAllocatorUnchanged` (`:356-375`); `assertDistinctMachinery` = its alias rule (`:81-83`) | Removes what a generator engine would otherwise copy (about 180 lines, E) |
| `runtime/wasmgc/async/prepared-async-frame-engine.ts` (461) | Keeps the Promise parts: Promise `resources()` (`bindFrame` + `promise`/`reaction`), its preflight (carrier, aliasing, host callbacks), `promiseFrameKind` (the seam implementation), `entryBody`, `step`, `suspendHost`, `suspendNative`, `assertAllocatorUnchanged` | 461 → about 290 lines (E) |
| **new** `runtime/wasmgc/frame/prepared-generator-frame-engine.ts` | `emitPreparedGeneratorFrame(plan, r)`: its preflight, `generatorFrameKind`, the factory body, `[...dispatch.body, unreachable]`, and its allocator check | In `frame/`, not `async/` as #7850 proposed: a generator is not async. The async engine does not move, so the #3527 lane sees no file move |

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
| `scratch` | `result, awaited, pending, suspended` (`:177-180`); the dispatch then adds `reason` (`:181`) | `at: i32`, then `reason` |
| `cell.read` / `write` | `[get(0), field(0)]` / `stateTo` (`:170`) | `[get(at)]` / `[constant(id), set(at)]` |
| `park` (built by the dispatch, not a member) | `[frame field 0 := next, ...spill(live)]`, equal to `:256`, because the async cell _is_ field 0 | The same frame write: a suspend must leave the resume state in the frame, never in `$at` |
| `prologue` | `[get(0), field(resultField), set(result)]`, plus `[get(result), set(pending)]` when native (`:276-281`) | `at := field0`. `at = -1` → `throw(construct(message))`. `at = -2` → `throw sent` / `(sent, 1)` / `(undefined, 1)` by mode. `mode = 1` → `field0 := -2`, return `(sent, 1)`. Then `field1 := sent`, `field2 := mode`, `mode = 2` → `field4 := sent`, and `field0 := -1` |
| `reject` | `[get(result), get(reason), call(rt.reject), drop, return]` (`:219`) | `[field0 := -2, get(reason), throw tag]` |
| `catches` | host: the `catch_all` with `caught` (`:284-286`); native: `[]` | `[]` |
| `suspend` | `term.awaited(e)`, `set(awaited)`, then `suspendHost`/`suspendNative` with `park` (`:254-262`) | Yield: `yielded(e)`, `park`, `i32.const 0`, `return`. Start: `undefinedValue()`, `park`, `i32.const 0`, `return` |
| `resolve` | `get(result)`, `value(e)`, `call(resolveValue \| fulfill)`, `drop`, `return` (`:239-245`) | `field0 := -2`, `value(e)`, `i32.const 1`, `return` |

The shared per-state arm keeps the rejected-resume check (`:222-233`) with the throw mode constant `2` for both kinds.
`resumeValue()` keeps reading frame field 1 (`:195-197`), because the generator prologue stores `sent` there.

The generator factory belongs to the generator engine: `newFrame(plan, r, frame, new Map())`, `set(frame)`,
`call resume(frame, 0, null)`, two `drop`s, then `extern.convert_any` of the frame. It runs state 0 (the parameter
prologue) up to the start suspend, so a prologue throw leaves the factory. The async `entryBody` keeps its Promise
creation and passes `{resultField → get(promise)}` as the slot map.

How each obstacle from the first plan review is resolved:

- **State cell.** The `cell` member owns the per-state test and `goto`/`branch`. `park` always writes frame
  field 0, so the async bytes do not change.
- **Local numbering.** `resumeParams` offsets every allocation.
- **Promise-specific input.** The dispatch reads only `FrameDispatchInput`.
- **Shared `reject`.** One member, used by both the rejected-resume check and the tag catch, exactly as `:219` is
  used today.

**Preflight and allocator check, by kind:**

| Step | Shared (dispatch module) | Async engine | Generator engine |
|---|---|---|---|
| preflight | `preflightFramePlan` (owner, handlers, dense states, unique values). `preflightFrameLayout(plan, r, trailing)` (dense parameters, fixed prefix, spill fields, conversion and undefined helpers, successors and live spills, unplanned fields) | `preflightPreparedFrame` calls both. Its own checks are the Promise shape, the result carrier, the aliasing of the four machinery functions and the host callbacks. `trailing = [resultField]` sits at today's result-field check (`:105-107`), so each single-defect message and its order hold | Calls both with `trailing = []`. Its own checks: `undefinedSource` is a helper, `entry ≠ resume`, and `typeError.message` is non-empty |
| binding | `bindFrame(r, functions)` → `{frame, tag, functionIndex, functions}` | `resources()` = `bindFrame(r, [entry, resume, fulfillStep, rejectStep, rt.reject, ...operations, ...runtime])` (the list of `:35-40`) + `promise`/`reaction` (`:51-52`) | `bindFrame(r, [entry, resume, typeError.construct, ...operations])` |
| after emission | `assertEmissionUnchanged(r, before, recheck)` runs `recheck` (the kind's preflight and binding), compares `frame`, `tag` and `functions`, then calls `r.assertCurrent()` | `assertAllocatorUnchanged` calls it with `preflightPreparedFrame` and `resources()`, then compares `promise` and `reaction` (today `:356-375`) | Calls it with its preflight and binding. It has no extra index |

The frame tests assert one defect per case (M, read: 18 distinct `toThrow` texts and one pattern in the
`issue-3527-*` and `7139` frame tests).

### Byte identity for async

The #7872 test (`tests/issue-7872-prepared-frame-emission.test.ts`) stays unchanged, and its six hashes must hold.
It keeps `Object.keys(preparedFrameEmissionFixtures)` as its exact set, so a new record leaves it untouched.

Before the first `src` edit, take these source-owned pins on base `18ae4124`, as #7872 did ("this harness on a copy
of that src"). Add them to `tests/helpers/prepared-frame-emission-fixtures.ts` as a second record,
`preparedFrameSourceFixtures`, and pin them in a new `tests/issue-7873-prepared-frame-pins.test.ts`.

| Pin | Harness | Terminators and paths it reaches |
|---|---|---|
| `native-source-two`, `native-source-live` | native kernel, source mode (`input()` of `issue-3527-native-frame-execution.test.ts:31-42`) | `suspend`, valued `resolve`, spill of a live value |
| `native-source-void` | the same, for `await seed; return;`. The kernel gains an `async.value.undefined` bridge stub in source mode (finding 5) | undefined `resolve` (`e.undefinedValue()`), which no #7872 fixture reaches |
| `host-source-two`, `host-source-call`, `host-source-void` | the host consumer: `prepareWholeIrProgram` (policy `{wasmgc, host}`) → `acceptPreparedIrProgram` → `emitAcceptedIrProgram` → `emitBinary` (`program-consumer.ts:282,490`, frame at `:1351,1429`; options `replayOptions("wasmgc")`, `tests/helpers/ir-whole-program-replay.ts:40-52`). Measured on base: `call` and `void` emit | `suspend`, valued and undefined `resolve`, a state-body call through `e.call` |

`goto`/`branch` keep their synthetic pins (`host-control`, `native-control`), because no real source reaches them
(finding 5). The generator fixtures are pinned in the same new test, with hashes taken on head, as they have no base.
The PR body shows `git diff --color-moved=dimmed-zebra` for every moved block, as #7872's did.

### Generator kernel and tests

**Can `tests/helpers/native-prepared-frame-kernel.ts` host a generator frame? No (M, read).** It lacks:

- a frame without the result field (`:89-103` always adds `seed` and a Promise `result`);
- `resume (frame, i32, externref) → (externref, i32)` (`:110`), and the absence of fulfil and reject steps (`:111-112`);
- generator resources: it builds `PreparedFrameResources` with a native Promise runtime (`:148-191`);
- a `TypeError` source (see below);
- an export JS can drive. `resume` takes `(ref $frame)`, so the kernel needs a `step(gen: externref, mode, sent)`
  wrapper (`any.convert_extern`, `ref.cast`, `call resume`), and the tag exported, so a test reads a thrown payload
  with `WebAssembly.Exception.getArg`;
- test-only operations: `boom()` throws on the tag (for the parameter prologue), and `reenter(frame)` calls `resume`
  on the running frame.

Plan:

- Move the token, handle and allocator bookkeeping (`:136-147`, `:169-190`) into a shared
  `tests/helpers/prepared-frame-allocator.ts`. It reserves nothing, so no pin moves.
- Add `tests/helpers/native-generator-frame-kernel.ts` (about 200 lines, E): synthetic
  `PreparedFramePlan<PreparedFrameYield>` → `emitPreparedGeneratorFrame` only.

**The kernel's `TypeError` source.** The generator kernel uses the production body builder with its own
reservations. It reserves an error struct, an `errorName` global and a `newTypeError (externref) → externref`
function, and fills the function with `buildErrorConstructorBody(error, 1, 1, {kind: "global", …})`, the builder
both `native-errors.ts` and `reserveFrameResolutionKernel` use. It also reserves an `isTypeError (externref) → i32`
export (`ref.test` of the error struct) and a `message` global holding the kernel text "Generator is already
running"; `typeError.message` is `[global.get message]`.

The struct shape, the `newTypeError` body and the `isTypeError` body move into a shared
`tests/helpers/kernel-type-error.ts`, which **fills only**. `reserveFrameResolutionKernel`
(`native-frame-resolution-kernel.ts:86-90,104,116,127,152-163`) calls those fills and keeps its own reservation
calls in their current order, so the async kernel modules keep their bytes. The test checks the thrown value with
`isTypeError(payload) === 1`. The message text is asserted end to end in #7874, where the real string literal
exists.

`tests/issue-7873-generator-frame.test.ts`, all synthetic, asserts `imports = []` in every case:

| Case | Expected |
|---|---|
| laziness | The factory runs no body state: a body operation that bumps a global is not observed until the first `next` |
| `next(v)` | `next()` → `(n, 0)`; `next(v)` → `(r, 1)`; the sent value reaches the resume local, read through a body operation |
| `return(v)` at start, mid-body, after completion | `(v, 1)` each time, then `next()` → `(undefined, 1)` |
| `throw(e)` at start, mid-body | throws `e`; then `next()` → `(undefined, 1)` |
| `throw(e)` after completion | throws `e`; the state stays completed |
| re-entrancy | `reenter` inside the body → the inner resume throws, `isTypeError` = 1; it escapes the outer body, which completes; then `next()` → `(undefined, 1)` |
| parameter-initialiser throw | state 0 calls `boom()` → the **factory** throws; no generator object is returned |
| goto/branch | a generator plan with a `branch` between two yields picks the arm by a parameter; `$at` carries the state and frame field 0 stays `-1` until the suspend |

**Both seam users are exercised in B2c-1** (lead condition A1):

- **Async:** the six #7872 pins, the six source-owned pins above, and the executed tests listed under acceptance.
  The native and host source pins reach the engine from real source programs.
- **Generator:** the table above, **synthetically only**. No source plan reaches it until #7886 adds the `dynamic`
  carrier. The PR body says so.

### Size (all E; budgets: 300 lines per function, 1,500 per file)

| Unit | Estimate |
|---|---|
| `prepared-frame-dispatch.ts` | about 260 lines; `emitFrameDispatch` about 110 |
| `prepared-async-frame-engine.ts` | 461 → about 290; `emitPreparedFrame` 160 → about 60, plus `promiseFrameKind` about 45 |
| `prepared-generator-frame-engine.ts` | about 160; `generatorFrameKind` about 75 (the prologue is about 35 instructions) |
| types | 147 → about 190 |
| **#7873 `src`** | **about +290 net** (about 470 added, 180 removed) |
| **#7873 tests** | **about +600**: kernel helpers about 260, generator tests about 200, pins test and fixtures about 140 |

No unit comes near a budget, so no `func-budget-allow` or `loc-budget-allow` grant is expected.

### Acceptance criteria

Correctness:

- Every generator case above executes in Node with zero imports.
- `tests/issue-7872-prepared-frame-emission.test.ts` is unchanged and green; the base-taken source pins hold.
- These tests keep their main results:
  - `issue-3527-native-frame-{execution,resolution,plan}`;
  - `issue-3527-prepared-frame-{runtime,import-boundary}`;
  - `issue-7139-native-frame-runtime`;
  - `issue-3518-compiler-boundaries`;
  - `issue-3518-program-codec-replay`;
  - `issue-7850-generator-{plan,producer}`.
- `check:prepared-bytes` is identical. Note: it reaches no frame code (#7879).
- gc `byte-diff-corpus --corpus sample` is identical. Note: it reaches no frame code (finding 6).
- Acorn M1/M2 is unchanged, on the same acorn run #7872 used.
- No test262 yield is expected or claimed.

Code quality:

- There is no generator copy of the state arms, locals, operation helpers, `hydrate`/`spill`, the preflight checks,
  the frame construction or the allocator compare.
- The seam has exactly the members above, each with two users. Its one-user variation (the host `catch_all`) is
  data, not a branch in the dispatch.
- Every new module stays under 300 lines, every function under 120 (E). There are no budget grants.
- `check:import-cycles`, `check:compiler-boundaries` (new rows) and `check:dead-exports` are green.
- An adversarial review (CLAUDE.md IR rule 2) is recorded in the PR body.

### Risks and open questions

| # | Item | Status |
|---|---|---|
| 1 | Async error messages for a single defect stay identical after the preflight split | Read (the tests assert one defect each); not yet run |
| 2 | The refactored kernels must keep their reservation order. The source pins catch a drift | Read; pins not yet taken |
| 3 | **B3 debt:** `return(v)` completes in the prologue. B3's `finally` must move it to the state, following the suspend's `returned` edge, as `throw` already does (finding 4) | Recorded for B3 |
| 4 | The generator engine reaches no real source plan before #7886 (finding 1) | Measured |
| 5 | Ownership: the engine and frame files belong to the #1373b/#3527 lanes. Post the seam on #7526 before the PR | Not done |
| 6 | The #7872 pin is green on this head | **Measured**: 7/7 pass, 2026-12-06 |

### Gate change (lead decision 2026-12-06)

The move of `get`, `set`, `constant`, `physicalIndex` and `sameType` into `frame/prepared-frame-dispatch.ts` broke
the compiler-boundaries inventory: `evidence-symbol-missing` for those five symbols. The held record
`held-b-unreferenced-functions` (`scripts/compiler-boundaries.json`) binds them to
`src/codegen/prepared-async-frame-engine.ts`, and the checker followed exactly one move, to
`runtime/wasmgc/async/prepared-async-frame-engine.ts`. Keeping the primitives in the async engine and importing them
into the dispatch (A′) adds a value-import cycle (`sccCountOver1` 4 → 5), so the lead chose to let the checker
follow move chains:

- `scripts/check-compiler-boundaries.mjs`: `movedPaths` follows `moves` from the original path, one symbol at a
  time. A move may list `symbols`; it then carries only those, and every other symbol stays at its `from`. A
  repeated path reports `move-cycle`, and more than 8 hops report `move-chain-too-long`; both fail the inventory. A
  `symbols` list that is not a non-empty array of names is an `invalid-move`, and the move is not stored. A symbol
  carried by a `symbols` move counts only at the last path of its chain, so a same-named binding earlier in the chain
  cannot stand in for it. A chain without a `symbols` move is now followed past its first hop, which main never did
  (it read one move only); the symbol still counts at any path of such a chain.
- `scripts/compiler-boundaries.json`: one new move, `runtime/wasmgc/async/prepared-async-frame-engine.ts` →
  `runtime/wasmgc/frame/prepared-frame-dispatch.ts`, with `symbols: [get, set, constant, physicalIndex, sameType]`.
  `resources`, `preflightPreparedFrame` and `emitPreparedFrame` are still searched only in the async engine. The
  record is unchanged: `expectedCount` 10, all ten `bound-unresolved`, no new record, and no
  `evidence-denominator-changed` against main.
- The base comparison pins the evidence records but not the `moves` table. Pinning moves changes how every future
  move is reviewed, so it is its own issue: [#7892](./7892-boundaries-pin-moves-in-base-comparison.md).
- `tests/issue-3518-compiler-boundaries.test.ts`: a chain A → B → C; a symbol deleted at the chain's end; a cycle;
  exactly 8 hops (bound) and exactly 9 (`move-chain-too-long`); a symbol outside a move's `symbols`, deleted at the
  origin, is missing even though its target declares the same name; a same-named binding earlier in a carried
  chain; an empty list, an object and a string as `symbols`. The held-B test declares each held symbol where its
  chain ends.

### Departures from the plan (implementation)

- **Prologue order.** The `return` check runs before the `completed` check: `return(v)` sets `COMPLETED` and
  returns `(v, 1)` from any state, so the completed branch handles only `throw` and `next`. Same observable result,
  one branch fewer. The re-entrancy check stays first; the tests resume a running generator with each mode.
- **Generator preflight.** `preflightGeneratorFrame` returns the canonical undefined helper, which the prologue calls
  for a completed `next()`, and refuses a plan whose resumed state has no `resume` operation: that state's
  rejected-resume check would never run, so a `throw(e)` would be dropped.
- **Seam shape.** There is no `FrameDispatchInput`: `emitFrameDispatch(plan, r, bound, resumeParams, kind)` reads
  the common resources and one binding. `bindFrame` returns that binding with `call`, `field` and `store` bound once
  for both engines. The dispatch also shares `whenEquals` (every state and mode test), `THROW_MODE` and `ext`, and
  one post-emission check (`assertEmissionUnchanged`) and one alias rule (`assertDistinctMachinery`) for both engines.
  `promiseFrameKind` takes the Promise type as a parameter.
- **Layering debt.** `defaultSpillInstr` moved to `frame/frame-defaults.ts`; `async/frame-defaults.ts` stays as a
  re-export at its path, an activated native-runtime layer entry (`activation-demoted` otherwise). `frame/` still
  imports the frame types from `async/prepared-async-frame-types.ts`: they are about 110 of its 167 lines, with 12
  importers, over the 80-line limit set for this PR. Filed as [#7891](./7891-ir-frame-kind-neutral-types.md) (lead, 2026-12-06).
- **Test helpers.** `kernel-type-error.ts` also exports `kernelText`, shared with the resolution kernel.
  `frame-kernel-ledger.ts` holds the module, ledger, `fn`, `get` and the fixed frame fields both frame kernels use,
  and the allocator over the ledger. The async kernel reserves its `async.value.undefined` stub only when the source
  plan needs it, so the other source kernels keep their bytes. The generator fixtures `generator-yield` and
  `generator-control` live in `prepared-frame-emission-fixtures.ts` and are pinned on head.

## Design for #7886 (B2c-2)

The program and backend layers. Lead decision A2: it includes the native `dynamic` frame carrier, so the planner is
tested on real source plans. Line references are on `18ae4124`.

### Target structure

**Program layer (`src/ir/program/`)**

| Module | Change | Reuses / removes |
|---|---|---|
| `prepared-async-frame-layout.ts` (159) | `authenticatedRuntime(input, mode, kind = "async-function")`: `:73` becomes `runtime.plan.kind !== kind \|\| fn.funcKind !== FRAME_FUNC_KIND[kind]`, which also stops the async planners from accepting a generator plan. `primary` `:147` compares `contract.promise` with the plan's ABI for `async-function`, and with `undefined` for a generator. That is only an absence check; a generator ABI contract that `primary` can authenticate is #7874's (see its corrections). `frameLayout` (`:93-130`) returns `{fields, values}` without the result field. New `withResultField(layout)` (`:127-128`, moved) serves both async planners. `scalar(…, "native")` (`:36-48`) maps `dynamic` to the symbolic carrier | One `FRAME_FUNC_KIND` table instead of the `funcKind !== "async"` literals (`:73`, adapter `:47`, and in #7874 `intrinsic-preparation.ts:812`) |
| `prepared-async-frame-declarations.ts` (174) | `frameMachinery(declarations, fields, auxiliaries)`. The table is `{key: {role, params, results}}` with a `"frame"` marker, iterated in insertion order, so the async declaration order (resume, fulfil, reject) holds. `PROMISE_FRAME_AUXILIARIES` holds today's rows (`:129-133`). `GENERATOR_FRAME_AUXILIARIES` is `{resume: [frame, i32, externref] → [externref, i32]}` | The callbacks branch (`:134-173`) is untouched |
| `prepared-async-frame-operations.ts` (208) | `:184-190` uses `planSuspendOperand` (below); a start suspend converts nothing. `convert` gains `externref ↔ native-dynamic` | One suspend arm for both kinds |
| `core/async-plan.ts` | `planSuspendOperand(plan, term, refuse)`, next to `awaitedOperand` (`:153-158`). Async: the awaited value, refusing yield and start. Generator: the yielded value or none, refusing await. **The guard is kept in both consumers** (review B6): the program layer above and the adapter below call the same helper | One guarded accessor; `awaitedOperand` becomes its async case |
| **new** `prepared-native-frame-bridges.ts` | `nativeFrameBridges(runtime)` → `{bridge, bridges}`: the provider-checked closure `prepared-native-async-frame-plan.ts:31-43`, moved | The generator plan would otherwise copy it |
| `prepared-native-async-frame-plan.ts` (76) | Uses `nativeFrameBridges`, `withResultField` and `PROMISE_FRAME_AUXILIARIES` | |
| **new** `prepared-native-generator-frame-plan.ts` | `planPreparedNativeGeneratorFrame(input)`, with the same file shape as the async sibling. It calls `authenticatedRuntime(…, "native", "generator")`, `primary`, `frameLayout`, `FrameOperations`, `operations.undefined()` always, and `frameMachinery(…, GENERATOR_FRAME_AUXILIARIES)`, inside the `FrameGap` → `unsupported` envelope (`feature: "prepared-native-generator-frame"`) | |
| `prepared-async-frame-contracts.ts` (141) | `PreparedNativeGeneratorFramePlan` (no `resultField`; `auxiliaries: {resume}`). The symbolic `{kind: "native-dynamic"}` joins `FrameField["type"]` (the `native-promise` precedent, `:123-127`), `FrameValue["type"]`, call parameters and results, and conversion ends | |

**Backend layer (`src/backend/wasmgc/`)**

| Module | Change | Reuses / removes |
|---|---|---|
| `resources/prepared-frame-layout.ts` (43) | Reserves each row of `plan.auxiliaries` in order (`:38-40` hard-codes three) and returns `PreparedFrameReservations<K>` | Same allocation order for async |
| **new** `resources/native-frame-resources.ts` | `bindNativeFrame(...)`: the kind-neutral body of `fillPreparedNativeAsyncFrame` (`prepared-native-async-frame.ts:171-231`). That is the owner and runtime checks, `NativeFrameBindings`, the bridge and call binding (`:95-110`), the replan-and-layout `assertCurrent`, `primary(role)`, the conversion and undefined mapping, and the resolution of `native-dynamic` to the backend's dynamic ref (checked nullable with a default) | Removes the copy a generator sibling would need (about 60 lines, E) |
| `resources/prepared-native-async-frame.ts` (238) | Keeps the Promise dependencies, `retainAssociations` and the Promise runtime binding; calls `bindNativeFrame` | 238 → about 170 (E) |
| **new** `resources/prepared-native-generator-frame.ts` | `reservePreparedNativeGeneratorFrame(tx, input, entry)` and `fillPreparedNativeGeneratorFrame(tx, reserved, d)`. `d` is `{tag, typeError: {construct, message}, dynamic, bridges, calls, assertAccepted}`: no promise, reaction or queue | About 95 (E) |
| `async/prepared-async-frame-adapter.ts` (297) | Split. `preparedFramePlanFromIr(fn, runtime, resources, suspend)` holds the shared mapping; `suspend(term)` builds the kind's payload through `planSuspendOperand`. The 268-line function is cut by concern: value mapping `:55-99`, instruction lowering `:100-176`, state mapping `:178-268`, mapping guard `:269-292`. `emitPreparedIrAsyncFrame` keeps `:53` and calls `emitPreparedFrame`; `emitPreparedIrGeneratorFrame` calls the generator engine | No function over about 110 (E) |

### Byte identity: pins for the adapter rewrite (review B1)

No real source reaches the adapter's `updates`/`goto`/`branch` mapping (finding 5). Before #7886's first `src` edit,
pin it on base `18ae4124` with synthetic async IR plans through the real adapter, host and native:

- `adapter-native-control` and `adapter-host-control`: an `IrAsyncFunctionPlan` with `goto`, `branch`, a state-body
  `call`, a loop-carried `updates` row, an `await`, and an undefined `resolve`. It is the five-state shape of
  `async-prepare-ir.ts:254-320`, with scalar parameters instead of `vec`.
- The native one runs through the kernel's source mode, with a synthetic input from the input helper below. That
  mode gains a call map for the state-body call (today it accepts only call-free plans). The host one runs through `reservePreparedAsyncFrame`/`fillPreparedAsyncFrame` with the same plan and a host attachment.

These cover `prepared-async-frame-adapter.ts:100-268`: lowering, `updates`, `goto`/`branch` and the undefined
resolve. The source-owned pins from #7873 keep holding.

### Tests

- `tests/helpers/native-generator-frame-input.ts` builds a `PreparedFrameInput` from a real source:
  - `lowerFunctionAstToIr` with the lowering option, then `prepareLinearSuspendingIrFunction(…,
    GENERATOR_SUSPENSION)`;
  - an attachment from `RuntimeManifestBuilder` + `createPreparedIrAsyncRuntime` (M, probe: both accept a
    generator plan);
  - a hand-built primary ABI entry.

  The same helper with an async plan feeds the adapter pins. #7874 replaces it with `prepareWholeIrProgram`.
- The generator kernel gains a source mode that runs through the planner and the
  `reserve`/`fillPreparedNativeGeneratorFrame` pair.

| Case | Expected |
|---|---|
| source-owned | `function* g(a: number) { yield a; return a; }` (resume values `dynamic`) through the planner and the resource: `run(7)`, then `next()` → `(7, 0)` and `(7, 1)`, and `next(v)` stores `v` through the `dynamic` carrier |
| planner/resource (synthetic) | synthetic generator plans for shapes the producer does not yet emit (a `branch`, a live spill of each scalar type) through the planner and the resource |
| planner refusals | an async planner given a generator plan gaps; the generator planner given an async plan gaps |

### Size (E)

| Part | `src` net |
|---|---|
| program layer without the carrier (layout, declarations, operations, `planSuspendOperand`, bridges, generator plan, contracts) | about +130 |
| backend layer (frame layout, `native-frame-resources.ts`, two resource siblings, adapter split) | about +130 |
| native `dynamic` carrier (symbolic type, `ext ↔ dynamic` conversions, backend resolution and its check) | about +150, the least certain part |
| **#7886 `src`** | **about +410 net (about 700 lines changed, with moves); tests about +500** |

The net estimate is under ~600 lines. The changed-line count including moves (about 700) is past it, and the carrier
is the most uncertain part (open question 1). If the carrier turns out to need its own conversion helper, #7886
should split it into its own PR.

### Risks and open questions

| # | Item | Status |
|---|---|---|
| 1 | How an `externref` sent value becomes the standalone `dynamic` ref: a plain `any.convert_extern` + `ref.cast` holds only if every sent value is already that ref. A boxed number from `next(1)` may need a classifying helper | Not verified |
| 2 | `NativeFrameBindings.function` interns a function type (`native-frame-bindings.ts:46`). Moving binding calls could change the interning order and so the bytes. The base pins catch it | Read |
| 3 | The #7874 obstacles are listed in `plan/issues/7874-ir-prepared-generator-admission.md` | Read |
