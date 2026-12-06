---
id: 7850
title: "IR native generator body (standalone, Prepared path)"
status: in-progress
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
related: [7849, 7851, 7852, 7855]
---

# IR native generator body (standalone, Prepared path)

Child B of [#7848](./7848-ir-standalone-native-generators.md). Builds on
[#7849](./7849-ir-resumable-plan-foundation.md) (`analysis/async-plan-graph.ts`, `analysis/promise-plan-abi.ts`; types
stay `IrAsync*`). Sync `function*` only. All refs below are on head `19462d597c` (main plus #7849).

## Findings that shape the plan

1. **Claim, then withdraw, verified on both lanes (ordinary pipeline).** A sync generator declaration whose body ends
   in `return;` passes `whyNotIrClaimable` (`select.ts:2135`; generator arm `L2221-2230` only buckets async generators
   and methods). `from-ast.ts:2065` then calls `refuseIrGenerator` (`L1702-1715`) unconditionally. Probe
   (`compile()`, gc and `target: "standalone"`, this head, 2026-12-06): `irPostClaimErrors` gets
   `{kind: "build", func: "gen", message: "...needs host-only env.__gen_create_buffer..."}`, a `warning` diagnostic
   `IR path failed for gen ... [IR-FALLBACK]`, and the generator falls back to legacy. Its IR-claimed caller stays IR
   (`irCompiledFuncs: ["run"]` for `function* gen(n:number){yield n; return;} export function run(){gen(1); return 1;}`).
   The bucket name (`imported-call-planning-unsupported`) is wrong. On the Prepared path, generators stop earlier at
   presentation (`ir-program-presentation.ts:380-389`, #7848 measurement), so the build throw is reachable only
   through an exported generator (`exportsAsValue`); not probed.
2. **The native async frame is not wired into any production program.** `reservePreparedNativeAsyncFrame` /
   `fillPreparedNativeAsyncFrame` (`backend/wasmgc/resources/prepared-native-async-frame.ts:59,166`) are called only by
   `tests/helpers/native-prepared-frame-kernel.ts`. Production plans only the host frame
   (`program/async-frame-setup.ts:63` → `planPreparedHostAsyncFrame`, from `program-physical-plan.ts:1229`;
   consumed at `program-consumer.ts:1345`). On standalone, `authenticatedRuntime` (`prepared-async-frame-layout.ts:66`)
   gaps every async frame. #3527 (blocked) calls its native frame "kernel integration, not public whole-program
   admission".
3. **The frame carries scalars only.** `scalar(type, …, "native")` (`prepared-async-frame-layout.ts:36-48`) gaps any
   non-`val` type, and every plan value is mapped through it (`L119-124`). Dynamic carriers, closures and strings,
   which make up most test262 generator bodies, cannot be frame values today.
4. **State bodies are `const` + `call` only.** `FrameOperations.instruction` (`prepared-async-frame-operations.ts:111-141`)
   gaps everything else; the linear producer lifts every other instruction into a derived helper
   (`async-linear-prepare.ts:285` `makeHelper`) and refuses all control (`isUnsupportedControl`, `L62-86`, which
   includes `if`, loops, `try`, `throw`, `br.label`, `switch`, `early.return`).
5. **No observable consumer without #7851.** `.next()` on the generator value fails in from-ast (`method call
   .next(...) on externref not in slice 4`, same probe). In #7850 alone a generator is observable only through its
   factory: parameter-initialisation throws at the call, and the body not running.

## Measurement (static, not a compile run)

AST scan with the repo's TypeScript of `/home/user/js2/test262/test`, 2026-12-06 (script kept in the session
scratchpad, not committed).

**#7848 sample, sync subset** (`.claude/worktrees/wtgen/.tmp/gen-sample.txt`, rows whose file does not mention
`async`): 58 rows.

| Shape | Rows |
|---|---|
| top-level `function*` declaration | 58 |
| yield only at statement level | 25 |
| no `yield` in any generator body | 31 |
| yield inside `if`/loop/`try` | 2 (both also `yield*`) |
| `yield*` | 4 |
| yield as an operand (`f(yield)`, `x = yield`) | 2 |
| generator methods / expressions also present | 7 / 4 |
| calls `.next`/`.return`/`.throw`, for-of, spread or `Iterator` on the generator | 43 |
| observable only through the factory (call-time parameter throw) | 4: `generators/dstr/{obj-ptrn-list-err, dflt-obj-ptrn-list-err, obj-ptrn-id-init-throws}`, `generators/dflt-params-abrupt` |

**Corpus, all sync generator files** (`function*` and no `async`, `language/ built-ins/ annexB/`): 1,881 files.
353 have only statement-level yields, 1,247 have no yield in a generator body, **191 (10 %) have a yield inside
`if`/loop/for-of/`try`/`switch`** (159 without `yield*`; 62 inside `try`), 103 use yield as an operand.

Consequence: the sample needs **no** structured-control splitter. The splitter is a measured 10 % follow-up, not
part of the first body slice.

## Implementation Plan

### Split decision

#7850 as scoped (contract, splitter, producer, frame, backend, selection) is too large for one reviewable PR, and
the splitter has no user in the sample. Three PRs, each with its own issue (ids from the allocator, by the lead):

| PR | Scope | Lands | Real user in the same PR |
|---|---|---|---|
| **B1** (new id) | `generator-selection.ts`; select-stage refusal in `select.ts` and `prepared-select-refusals.ts`; `refuseIrGenerator` deleted | **first, alone** | `select.ts` and the Prepared refusal walk |
| **B2 = #7850** | generator plan kind and ABI, `cause`, generalised linear producer, `gen.start`/`gen.yield`, generator `frameLayout`, generator frame plan and backend resource, generator engine variant | after B1 | the Prepared producer loop (`runtime-program-producers.ts:52-77`) and the native frame kernel tests |
| **B3** (new id) | `passes/resumable-split.ts` (yield in `if`/loops/`try`), per-state handler region, `finally` handler kind, return-mode routing | after #7851 and #7848 (a), once a sample re-run shows rows stopping on `generator-yield-in-control` | the generator producer; then optionally async |

Missing foundation, outside #7850 (new issue, lead to allocate): **native resumable-frame admission on the Prepared
standalone program**: wire native frames into `program-physical-plan.ts:1229` and `program-consumer.ts:1345`, and
type frame values through the backend's IrType lowering instead of `scalar()`. Async (#3527) needs the same work.
No generator row can pass on the Prepared path without it.

### B1: select-stage refusal (bug fix, lands first)

- **New `src/ir/generator-selection.ts`**, sibling of `async-selection.ts` (83 lines), same shape: one options
  interface, one exported predicate.
  ```ts
  export function generatorIrRefusal(fn: ts.FunctionLikeDeclaration, options: IrGeneratorSelectionOptions | undefined): string | undefined
  ```
  Returns a detail string (the sub-bucket) or `undefined` (admit). In B1 it refuses every sync generator
  (`"no IR generator lowering"`), so it never returns `undefined`. It is consulted only for `asteriskToken` functions.
- **`IrFallbackReason`** (`shared/contracts/ir-preparation-failure.ts:10`): add `"generator-function"`, next to
  `"async-generator"` and `"async-function"`. It is also an `IrUnsupportedCode` (`L102-103`), so both pipelines use
  one label. `check:ir-fallbacks` classes it as deferred (as it does `async-function`); run `-- --update`, which drops
  the post-claim `build` row.
- **`select.ts:2221-2230`**: after the async-generator check, `if (isGenerator && !isMethod)` → return
  `"generator-function"` when `generatorIrRefusal` refuses (detail recorded under `trackFallbacks`). Methods keep
  `"deferred-feature"` (#7838 owns them). The yield statement arms (`L4824-4834`, `L6245-6254`) stay as they are:
  unreachable in B1, used again in B2.
- **`prepared-select-refusals.ts:78`** (`preparedSelectRefusal`): in the per-source statement walk, a top-level
  `FunctionDeclaration` with `asteriskToken` and no `async` consults the same predicate and returns
  `failureAt(owner, {kind: "unsupported", code: "generator-function", stage: "select", detail})`. The owner is the
  declaration's unit (`ownerAt(inventory, unitId, unit)`, as `classRefusal` does). Nested generators already fail
  closed (`select.ts:7531`, `L2622`).
- **`from-ast.ts`**: delete `refuseIrGenerator` (`L1702-1715`). `L2065` becomes
  `throw new IrInvariantError("selection-preparation-mismatch", "build", …)`, the existing pattern at `L2196`. Any
  generator that reaches the builder is now a selection bug, not a demotion.
- **Caller effect (needs lead sign-off).** The call-graph closure (`select.ts:1374-1402`) now demotes the IR caller of
  a refused generator (`run` above becomes `call-graph-closure`). The gc bytes of such modules change: the caller
  moves from IR to legacy, and the generator was already legacy. No exemption is proposed, because a refused callee
  has no override row (`codegen/index.ts:3479` iterates claims only), so an exempt caller would fail on its callee
  type. `byte-diff-corpus --corpus sample` must show differences **only** in modules that contain a sync generator
  declaration. The PR lists them.
- Tests: `tests/issue-<B1>-generator-select-refusal.test.ts`:
  - gc and standalone: no `irPostClaimErrors` entry for `gen`, fallback reason `generator-function` at select;
  - the program still runs (legacy native generator) with the same result;
  - the Prepared refusal: `preparedSelectRefusal` on an inventory with an exported generator returns
    `stage: "select"`, `code: "generator-function"`.

  Re-run `tests/issue-680.test.ts`, `issue-2571-native-method-generators`, `issue-2581-objlit-method-generators`,
  `issue-7010-regime-eager-buffer-generators` and `issue-3341-strict-postclaim`.

### B2 (#7850): the contract change, `src/ir/core/async-plan.ts`

Additive and kind-keyed. An async plan gains no key, so its canonical JSON, its hash and its verifier errors stay
the same. `canonicalJson` (`analysis/async-plan.ts:562`) throws on `undefined` values, so optional keys must be
**absent**, never `undefined`.

| Element | Today | B2 |
|---|---|---|
| plan `kind` / `abi` | `"async-function"` + `IrCanonicalPromiseAbi` (`L140-153`, `L26-33`) | `IrAsyncPlan = IrAsyncFunctionPlan \| IrGeneratorPlan`, discriminated by `kind`, with shared fields in one `IrAsyncPlanCommon`. `IrGeneratorPlan.abi: IrGeneratorAbi { kind: "generator-object"; version: 1; returnType: IrType \| null }` (`null` = `undefined` completion value) |
| suspend terminator (`L89-100`) | one shape, operand `awaited` | `IrAsyncSuspendTerminator = IrAwaitSuspend \| IrYieldSuspend \| IrStartSuspend` over one base (`site`, `kind: "suspend"`, `resume`, `rejected`, `live`). Await: `cause?: never`, `awaited` (async JSON unchanged). Yield: `cause: "yield"`, `yielded`. Start: `cause: "start"`, no operand |
| resume modes | Promise edges `fulfilled` / `rejected` | expressed as edges, not as a field. `next(v)` follows `resume` and binds the sent value as a `"fulfilled"` resume; `throw(e)` follows `rejected` (`reject` = complete and rethrow); `return(v)` completes with `{v, done: true}` (B2 has no handlers, so there is no edge). B3 adds `returned` to the yield suspend together with the `finally` handler kind. A mode tuple field would duplicate what the edges say |
| completions | `resolve` / `reject` / `complete` | unchanged names (no rename, #7849). In a generator plan, `resolve` = return completion (`{value, done: true}`), `reject` = throw completion |
| handler kind (`L82-87`) | `"catch"` | unchanged in B2. `"finally"` lands in B3 with its first user |

Why `cause: "start"`, a third value beyond await|yield: GeneratorStart suspends after FunctionDeclarationInstantiation
(spec state *suspendedStart*). Parameter initialisation runs at the call and may throw there; the body runs on the
first `next`. The plan's entry state is that prologue, ending in exactly one start suspend. Its target binds the
ignored first `next` argument, so all three causes share one `resume` shape and `stateEdges` needs no new arm.

Verifier (`analysis/async-plan.ts`):
- `L284`: accept both kinds. `L290`: the ABI check dispatches by kind, `verifyCanonicalPromiseAbi` or a new
  `verifyGeneratorAbi`.
- `verifyPromiseSettlement` (`L407`) and `verifyPromiseRuntimeIntents` (`L508`) run for `async-function` only, at
  the same positions, so async error order is unchanged.
- New `analysis/generator-plan-abi.ts`, sibling of `promise-plan-abi.ts` (same file shape and report type):
  - `generatorAbi(returnType)`;
  - `verifyGeneratorAbi`: the ABI literal; the entry state ends in the only start suspend; no await suspend; no
    yield or start in an async plan;
  - `verifyGeneratorReturn`: the `resolve` operand matches `abi.returnType`;
  - `verifyGeneratorRuntimeIntents`: only `value.undefined` and `promise.number.bridge`, the latter used for f64 →
    externref boxing of a yielded value.
- `L355` (`unlowered-async-control`) also flags `gen.start` / `gen.yield` left in a state body.
- `async-plan-graph.ts` `terminatorUses` (`L37`) returns the suspend operand through one helper,
  `suspendOperand(t)` (`awaited` | `yielded` | none). `stateEdges` is unchanged.
- `promise-plan-abi.ts` `irAsyncPlanNeedsNumberBridge` (`L84`) and `requiredRuntimeIntents` (`L97`) read `awaited`;
  they narrow on `cause === undefined`. `canonicalPlanInput` (`L528`) is unchanged.

### B2: producing the plan (no new splitter)

- **Front-end, `from-ast.ts`, net growth ≤ 0** (the eager-buffer code it replaces is larger):
  - `L2065`: `builder.setFuncKind("generator")`. After the destructuring preamble (`L2144-2146`) and before the body
    statements, emit `gen.start`.
  - `lowerYield` (`L10877`): `yield v;` / `yield;` emit `gen.yield { operand }` (result = sent value, `dynamic`;
    unused while the selector admits only the statement form). The `yield*` branch stays a selector refusal (#7851).
  - `lowerTail` generator arm (`L2816-2849`): `return v` lowers like an ordinary return (value coerced to
    `abi.returnType`), so no `gen.setReturn` / `gen.epilogue`.
  - The `lowerEarlyReturn` guard (`L12935`) stays (selection refuses early returns in B2).
- **Dialect, `core/dialect/js.ts`**: add `gen.start` and `gen.yield` next to `gen.push` (`L474`). Re-export them
  through `nodes.ts` (rules R1/R2). The `runtime/verify.ts` and `lower-generic.ts` arms throw an invariant: these
  instructions exist only between from-ast and the producer. #7852 deletes `gen.push`, `gen.epilogue`,
  `gen.yieldStar` and `gen.setReturn`.
- **Producer: generalise `prepareLinearSuspendingIrFunction`** (`async-linear-prepare.ts:348-535`) instead of writing
  a sibling. It takes a suspension profile, `{ kind, abi(fn), suspension(instr) → {cause, operand} | null,
  intents(plan) }`:
  - async: `await` → await suspend, block `return` → `resolve`, Promise ABI and intents;
  - generator: `gen.start` → start suspend, `gen.yield` → yield suspend, `return` → `resolve`.

  The split loop (`L393-450`), the slot aliasing, `makeHelper`, the liveness via `asyncPlanLiveIn` /
  `suspendLiveValues`, and the spill derivation are shared unchanged. `awaitCount` becomes `suspendCount`. A generator
  needs exactly one start suspend; a generator with zero yields is valid (31 sample rows).
  `isUnsupportedControl` (`L62-86`) is unchanged, so B2 accepts exactly the async straight-line shape.

  `async-prepare-ir.ts` `prepareSuspendingIrFunction` (`L794`) keeps calling the async profile. Async output must
  stay byte-identical (`check:prepared-bytes`).
- **Wiring, `runtime-program-producers.ts:52-77`**: `fn.funcKind === "generator"` takes the generator profile, with
  the same provenance and derived-id checks as the async branch (`L83-111`). A refusal returns `locatedFailure(...,
  "body-shape-rejected", "build")`, as async does today.

### B2: selection (`generator-selection.ts`, refined)

The admit predicate mirrors exactly what the producer accepts syntactically, so a syntactic shape is never refused
after select. Named refusal details, checked in this order:

| Detail | Shape | Owner |
|---|---|---|
| `generator-host-target` | target not host-free (gc). The gc lane never admits | permanent until the JS lane retires |
| `generator-ordinary-pipeline` | the ordinary selector (legacy native `__GenState` serves it); only the Prepared refusal walk can admit | permanent (IR-only goal is measured on Prepared) |
| `generator-frame-unadmitted` | Prepared standalone, until native resumable-frame admission lands | the admission issue flips it |
| `generator-yield-delegate` | `yield*` | #7851 |
| `generator-yield-operand` | `yield` not in statement position | B3 |
| `generator-body-control` | an `if`/loop/`try`/`switch`/labeled/`throw`/early `return` statement, or a conditional / logical operator in the body or in a parameter default (mirrors `isUnsupportedControl`) | B3 |
| `generator-method`, `generator-expression` | stay `deferred-feature` and `select.ts:2622` | #7838, #7851 |

Because of `generator-frame-unadmitted`, B2 changes no production verdict: it is a kernel-tested foundation, the
#3527 precedent. The admission issue removes that row in the PR that wires the frame.

### B2: frame and backend reuse

| Piece | Generator use |
|---|---|
| `FrameDeclarations`, `primary`, `abiCallable`, `gap`/`FrameGap` (`program/prepared-async-frame-*.ts`) | unchanged |
| `authenticatedRuntime` (`layout.ts:62-91`) | accepts `funcKind` = plan kind (`"async"` ↔ `async-function`, `"generator"` ↔ `generator`); the native mode only, for a generator |
| `frameLayout` (`layout.ts:93-130`) | kind parameter. Generator: the same 5-field prefix, no `result` field (`resultField` becomes optional in the generator plan type), params and spills unchanged. The `ref-cell`/`receiver` gap (`L109`) stays (B3/#7851) |
| `frameMachinery` (`declarations.ts:105-140`) | takes its auxiliary roles as an argument. Async passes `{resume: [frame]→[], fulfill, reject}` (same rows, same order); generator passes `{resume: [frame, i32, ext]→[ext, i32]}` |
| `FrameOperations.states()` (`operations.ts:142-201`) | the suspend arm validates and converts `suspendOperand(t)` instead of `awaited`; `rejected.kind === "reject"` stays required (B2 has no handlers). Shared by both kinds |
| `prepared-native-async-frame-plan.ts` (76) | new sibling `program/prepared-native-generator-frame-plan.ts`, same file shape: no Promise field, `number.box`/`async.value.undefined` bridges only |
| `backend/wasmgc/resources/prepared-native-async-frame.ts` (238) | new sibling `resources/prepared-native-generator-frame.ts`: reserve via `reservePreparedFrameLayout` (generalised the same way as `frameMachinery`), bind bridges and calls with `NativeFrameBindings`; no promise, reaction or queue dependencies |
| `backend/wasmgc/async/prepared-async-frame-adapter.ts` (297) | `L47` accepts the generator kind; the value, call and conversion mapping is shared |
| `runtime/wasmgc/async/prepared-async-frame-engine.ts` `emitPreparedFrame` (`L157-419`, about 260 lines, function budget 300) | **split before adding**: move the kind-neutral part verbatim to `runtime/wasmgc/frame/prepared-frame-dispatch.ts`. That part is the locals, `operation()`, `hydrate`/`spill` (`L205-214`), the state arms for body, `goto`, `branch` (`L215-238`), the dispatch loop (`L329`) and the `try_table` shell. It is parameterised by a *state cell* (read and write) and by a per-kind `edges` object (suspend, resolve, reject, rejected-resume, entry). Async passes the frame field and its current Promise edges, byte-identical. New `runtime/wasmgc/async/prepared-generator-frame-engine.ts` supplies the generator edges |

How a generator resume differs from the async resume:

| | Async resume `(frame) → ()` | Generator resume `(frame, i32 mode, externref sent) → (externref value, i32 done)` |
|---|---|---|
| inputs | mode/sent written into the frame by the fulfil/reject steps | written into frame fields 2/1 first, so the shared arms' `resumeValue()` (field 1) work unchanged |
| state cell | frame field 0 | local `$at`, loaded from field 0. The frame then holds `EXECUTING (-1)` while the body runs; a resume that finds `-1` throws `TypeError` (re-entrancy) |
| prologue | none | `COMPLETED (-2)`: next → `(undefined, 1)`, return → `(sent, 1)`, throw → throw `sent`. Throw or return mode at any suspended state (start included): `COMPLETED`, then the same results; B2 has no handlers, so every abrupt resume completes |
| suspend | classify the awaited value, install the reaction, `return` | yield: convert `yielded` → externref, store spills, `field0 := resume state`, return `(v, 0)`. Start: store spills, `field0 := target`, return `(undefined, 0)` |
| `resolve` | settle the Promise | `field0 := COMPLETED`, return `(v or undefined, 1)` |
| `reject` / escape | reject the Promise | `field0 := COMPLETED`, throw on the shared tag (`bound.tag`); the `try_table` catch does the same, then rethrows |
| entry (factory) | create the Promise and frame, call resume, return the Promise | allocate the frame (`state = 0`, params), call `resume(frame, NEXT, undefined)`, which runs the parameter prologue up to the start suspend (a prologue throw propagates to the caller), then return the frame as `extern.convert_any`. #7851 replaces the externref with `(ref $IrGenerator)` |
| steps | fulfil/reject steps | none |

`$IrGenerator` (shared base with a `resume` funcref) is **not** in B2: it has no consumer before #7851's dynamic
dispatch, and its struct ↔ func-type recursion needs a rec-group reservation the ledger does not offer
(`module-reservations.ts:526-546` reserves only self-referential structs). #7851 adds it with its first user.

### Yield (honest)

| After | test262 passes on the Prepared path |
|---|---|
| B1 | 0 (verdict-neutral; moves a post-claim demotion to a select refusal) |
| B2 (#7850) | 0 (kernel-tested foundation; production still refuses with `generator-frame-unadmitted`) |
| + native frame admission | 0 alone (presentation still refuses generator files) |
| + #7848 (a) presentation | at most 4/58 sync sample rows (factory-only rows above). Estimate; it needs closures for `assert.throws` callbacks and parameter-default prologues without control instructions (`generator-body-control`) |
| + #7851 | the 25 statement-level-yield and 31 no-yield sample rows become reachable; how many pass is not estimated |

The lead's rule ("foundations first, measure yield") is met only by the chain. The first measurable passes come with
admission + (a) + #7851. Merging B2 with #7851 was considered and rejected: one PR would carry contract, producer,
frame, engine split, typed value and dispatch, which is too large for an adversarial review.

### Acceptance criteria

Correctness, B1:
- The probe programs above show no generator post-claim error on gc or standalone; the fallback reason is
  `generator-function`.
- `check:ir-fallbacks` is updated on purpose: the post-claim `build` row is gone and the deferred bucket is named.
- gc `byte-diff-corpus --corpus sample`: differences only in modules that declare a sync generator, listed in the PR
  and signed off by the lead.
- `check:prepared-bytes` identical. No ES5 edition regression (`check:edition-ratchet`).

Correctness, B2:
- `check:prepared-bytes` identical (async plans, async frames, the engine split).
- gc byte-identical (generators are refused on gc).
- Existing async plan tests keep their main results, plus a golden test: `serializeIrAsyncPlan` and
  `hashIrAsyncPlan` of the #7849 fixtures are unchanged.
- `tests/issue-7850-generator-plan.test.ts`, verifier on synthetic plans:
  - a valid generator plan;
  - a missing or duplicate start suspend;
  - an await in a generator plan, and a yield in an async plan;
  - a `resolve` type that does not match `abi.returnType`.
- `tests/issue-7850-generator-producer.test.ts`, from source via `lowerFunctionAstToIr` and the generator profile:
  - zero yields; one yield; two yields with a live f64 spill;
  - a destructured parameter whose prologue lands in the entry state.
- `tests/issue-7850-native-generator-frame.test.ts` on `tests/helpers/native-prepared-frame-kernel.ts`, executed:
  - laziness (no body effect before the first `next`);
  - `next(v)` order and values; `(undefined, 1)` after completion;
  - `return(v)` at start, mid-body and after completion;
  - `throw(e)` at start (no body effect) and mid-body;
  - re-entrancy `TypeError`;
  - a parameter-initialiser throw raised by the factory;
  - zero imports.

Code quality (B1 and B2):
- One liveness, one linear producer and one dispatch builder, shared by `await` and `yield`. No generator copy of
  `frameLayout`, `FrameDeclarations`, `FrameOperations` or the state arms.
- `generator-selection.ts` and `generator-plan-abi.ts` mirror the file shape of their async siblings. Each new module
  is under 300 lines; `emitPreparedFrame` and the new engine functions stay under the 300-line function budget
  without a grant.
- `from-ast.ts` and `select.ts`: net growth ≤ 0 in B2, at most the delegation lines in B1. No `loc-budget-allow` or
  `func-budget-allow`.
- An adversarial review (CLAUDE.md IR rule 2) is recorded in each PR body.

## Risks and open questions

- **gc bytes in B1** (above): a deliberate change that needs the lead's sign-off against the "gc byte-identical" rule.
- **Prepared callable ABI of the factory** (not verified): how the Prepared ABI derives the physical result of a
  `funcKind: "async"` owner (`primary`, `layout.ts:132`); a generator needs the same rule with externref.
- **Parameter-default prologues** (not verified): whether `lowerBindingPattern` with defaults emits `if`/`select`
  instructions. `select` is accepted by the producer; `if` is refused. This decides whether the 4 factory-only rows
  need B3.
- **`promise.number.bridge` naming**: the generator reuses the provider for number boxing. A rename belongs to the
  dropped type rename.
- **#7855**: duplicate state ids can hang the liveness fixpoint. Generator producers number states densely, so they
  are not affected; the B2 verifier tests include no duplicate ids.
- **Ownership**: `async-linear-prepare.ts`, `prepared-async-frame-*` and the engine belong to the #1373b/#3527
  lanes. Post the engine split and the producer profile on #7526 before the B2 PR.

[#7848]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=7848-ir-standalone-native-generators
