---
id: 7850
title: "IR generator plan contract and producer profile (B2a)"
status: done
sprint: current
created: 2026-12-06
updated: 2026-12-06
completed: 2026-12-06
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
depends_on: [7857]
related: [7849, 7851, 7852, 7855, 7858, 7859, 7872, 7873, 7874]
# 2026-12-06 (#7850): never-checked switch arms for the two new IR kinds `gen.start`/`gen.yield`; an arm cannot live outside its switch
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/lower-generic.ts
  - src/ir/prepared-component-dependencies.ts
  - src/ir/runtime/verify.ts
# 2026-12-06 (#7850): never-checked switch arms for the two new IR kinds `gen.start`/`gen.yield`; an arm cannot live outside its switch
func-budget-allow:
  - src/ir/lower-generic.ts::lowerIrFunctionBody
  - src/ir/lower-generic.ts::emitInstrTree
  - src/ir/passes/inline-small.ts::renameInstrOperands
  - src/ir/prepared-component-dependencies.ts::collectFunctionEvidence
---

# IR generator plan contract and producer profile (B2a)

Child B2a of [#7848](./7848-ir-standalone-native-generators.md). Builds on
[#7849](./7849-ir-resumable-plan-foundation.md) (`analysis/async-plan-graph.ts`, `analysis/promise-plan-abi.ts`; types
stay `IrAsync*`) and [#7857](./7857-ir-generator-select-refusal.md). Sync `function*` only. Line refs are on main
`98e072f2` (2026-12-06, #7857 merged) unless a finding names another head.

**Split (lead decision, 2026-12-06).** A fresh plan review found the original B2 too large for one PR. It is now four
issues, each its own PR:

| Child | Scope | Needs |
|---|---|---|
| **B2a #7850** (this issue) | generator plan kind and ABI, `cause`, `analysis/generator-plan-abi.ts`, verifier, the from-ast generator lowering behind a lowering option, the linear producer's suspension profile | #7857 |
| **B2b** [#7872](./7872-ir-prepared-frame-dispatch-split.md) | kind-neutral frame dispatch split out of the async engine, byte-identical | — |
| **B2c** [#7873](./7873-ir-native-generator-frame.md) | generator `frameLayout` kind, frame plan and backend resource, generator engine; kernel-tested | B2a, B2b |
| **B2d** [#7874](./7874-ir-prepared-generator-admission.md) | Prepared admission: frame setup, runtime attachment, dynamic carrier, `abort-bodies.ts` exclusion, host-free lanes set the lowering option | B2c, #7852 |

The frame, engine and admission design below stays in this file as the shared design reference; the child issues own
their parts.

## Findings that shape the plan

1. **Claim, then withdraw, verified on both lanes (ordinary pipeline).** A sync generator declaration whose body ends
   in `return;` passes `whyNotIrClaimable` (`select.ts:2135`; generator arm `L2221-2230` only buckets async generators
   and methods). `from-ast.ts:2065` then calls `refuseIrGenerator` (`L1702-1715`) unconditionally. Probe
   (`compile()`, gc and `target: "standalone"`, this head, 2026-12-06): `irPostClaimErrors` gets
   `{kind: "build", func: "gen", message: "...needs host-only env.__gen_create_buffer..."}`, a `warning` diagnostic
   `IR path failed for gen ... [IR-FALLBACK]`, and the generator falls back to legacy. Its IR-claimed caller stays IR
   (`irCompiledFuncs: ["run"]` for `function* gen(n:number){yield n; return;} export function run(){gen(1); return 1;}`).
   The bucket name (`imported-call-planning-unsupported`) is wrong. #7857 fixed this on the host-free lanes (select
   refusal `generator-function`); gc keeps it as a known defect.

   On the Prepared path an **exported** generator already compiles (plan review, main `e4855be1`): `export function*
   gen(n){yield n;} var g=gen(1);` gives `success: true`, 0 imports, and `$gen` is an abort body (`unreachable`), so
   the call traps with a `RuntimeError`. `abort-bodies.ts:17-19` says the slice that lowers generators must exclude
   them there, because a generator call runs no body. B2d (#7874) does that.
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

## Measurement (compile run)

Main `e4855be1`, 2026-12-06, CI chunk runner (`tests/test262-chunk-dynamic.test.ts`, `TEST262_COMPILER_PATH=ir
TEST262_TARGET=standalone TEST262_ORACLE_MODE=honest`).

- **Nightly.** Run 47597937260, head `aabc9132`, IR standalone, 48,735 rows. Files that use `function*` and not
  `async`: 1,882 rows; 128 pass, 7 fail, 1,747 compile errors. First stops: the presentation refusal 785, closure
  return annotation 220, closure default parameter 75, class method/getter producers about 190, `Symbol` not in scope
  67, closure parameter annotations 64. No row reaches a generator body today.
- **Probe.** 803 rows of the #7848 presentation bucket use `function*` and not `async`; a 150-row sample
  (`random.seed(7850)`, list in `.claude/worktrees/wtgen/.tmp/sgen-filter.txt`, not committed). Probe: non-exported
  sync `function*` declarations admitted as `slots: "none"` (`ir-program-presentation.ts`, `ordinary`), which is
  #7848 (a).

  | Run | pass | fail | compile_error |
  |---|---|---|---|
  | base | 0 | 0 | 150 (presentation 150) |
  | probe | 0 | 42 | 108 |

  **32/150 (21 %)** stop on the missing generator body (`generator X needs host-only env.__gen_create_buffer`). That
  is the wall #7850 removes; scaled to the 803 rows, about 170. The other first stops are not generator stops:
  argument-count mismatch 14, `Symbol` 10, closure annotations 14, class producers 21, Prepared intrinsics 10.
- **Yield of #7850 itself:** 32/150 rows move past the body wall, together with #7848 (a). Passes among them need
  `.next()` on the generator value (#7851): 43 of the 58 rows of the #7848 sync sample call it. Passes from #7850
  plus (a) alone are not estimated; the factory-only rows are the upper bound: 2/58, because
  from-ast refuses default parameters (`from-ast.ts:1944`), which rules out `dflt-params-abrupt` and
  `dflt-obj-ptrn-list-err`.

## Implementation Plan

### B1: landed as #7857

See [#7857](./7857-ir-generator-select-refusal.md). What #7850 inherits: `generator-selection.ts` with
`generatorSelectionOption(hostFree)` and `generatorSelectionRefusal(isMethod, options)`, and the `generator-function`
fallback reason. `refuseIrGenerator` stays for the gc lane, so #7850 does not delete it; #7852 retires the gc eager
path separately.

### B2a: the contract change, `src/ir/core/async-plan.ts`

Additive and kind-keyed. An async plan gains no key, so its canonical JSON, its hash and its verifier errors stay
the same. `canonicalJson` (`analysis/async-plan.ts:576`) throws on `undefined` values, so optional keys must be
**absent**, never `undefined`.

| Element | Today | B2 |
|---|---|---|
| plan `kind` / `abi` | `"async-function"` + `IrCanonicalPromiseAbi` (`core/async-plan.ts`) | `IrAsyncPlan = IrAsyncFunctionPlan \| IrGeneratorPlan`, discriminated by `kind`, with shared fields in one `IrAsyncPlanCommon`. `IrGeneratorPlan.abi: IrGeneratorAbi { kind: "generator-object"; version: 1; returnType: IrType \| null }` (`null` = `undefined` completion value) |
| suspend terminator (`L89-100`) | one shape, operand `awaited` | `IrAsyncSuspendTerminator = IrAwaitSuspend \| IrYieldSuspend \| IrStartSuspend` over one base (`site`, `kind: "suspend"`, `resume`, `rejected`, `live`). Await: `cause?: never`, `awaited` (async JSON unchanged). Yield: `cause: "yield"`, `yielded`. Start: `cause: "start"`, no operand |
| resume modes | Promise edges `fulfilled` / `rejected` | expressed as edges, not as a field. `next(v)` follows `resume` and binds the sent value as a `"fulfilled"` resume; `throw(e)` follows `rejected` (`reject` = complete and rethrow); `return(v)` completes with `{v, done: true}` (B2 has no handlers, so there is no edge). B3 adds `returned` to the yield suspend together with the `finally` handler kind. A mode tuple field would duplicate what the edges say |
| completions | `resolve` / `reject` / `complete` | unchanged names (no rename, #7849). In a generator plan, `resolve` = return completion (`{value, done: true}`), `reject` = throw completion |
| handler kind (`L82-87`) | `"catch"` | unchanged in B2. `"finally"` lands in B3 with its first user |

Why `cause: "start"`, a third value beyond await|yield: GeneratorStart suspends after FunctionDeclarationInstantiation
(spec state *suspendedStart*). Parameter initialisation runs at the call and may throw there; the body runs on the
first `next`. The plan's entry state is that prologue, ending in exactly one start suspend. Its target binds the
ignored first `next` argument, so all three causes share one `resume` shape and `stateEdges` needs no new arm.

Verifier (`analysis/async-plan.ts`):
- `L323`: accept both kinds. `L329`: the ABI check dispatches by kind, `verifyCanonicalPromiseAbi` or a new
  `verifyGeneratorAbi`.
- `verifyPromiseSettlement` (`L449`) and `verifyPromiseRuntimeIntents` (`L522`) run for `async-function` only, at
  the same positions, so async error order is unchanged.
- New `analysis/generator-plan-abi.ts`, sibling of `promise-plan-abi.ts` (same file shape and report type):
  - `generatorAbi(returnType)`;
  - `verifyGeneratorAbi`: the ABI literal; the entry state ends in the only start suspend; no await suspend; no
    yield or start in an async plan;
  - `verifyGeneratorReturn`: the `resolve` operand matches `abi.returnType`;
  - `verifyGeneratorRuntimeIntents`: only `value.undefined` and `promise.number.bridge`, the latter used for f64 →
    externref boxing of a yielded value.
- `L400` (`unlowered-async-control`) also flags `gen.start` / `gen.yield` left in a state body.
- `async-plan-graph.ts` `terminatorUses` (`L37`) returns the suspend operand through one helper,
  `suspendOperand(t)` (`awaited` | `yielded` | none). `stateEdges` is unchanged.
- `promise-plan-abi.ts` `irAsyncPlanNeedsNumberBridge` (`L82`) and `requiredRuntimeIntents` (`L95`) read `awaited`;
  they narrow on `cause === undefined`. `canonicalPlanInput` (`L542`) is unchanged.

### B2a: producing the plan (no new splitter)

- **Lowering option (lead decision (A), 2026-12-06: option 2).** from-ast lowers a generator only when its lowering
  options carry `lowersGeneratorFunctions: true`, a sibling of `generatorSelectionOption` in `generator-selection.ts`
  (`generatorLoweringOption(hostFree)`). No lane sets it in B2a; the producer tests do. B2d sets it on the host-free
  Prepared lanes. Without it `L2066` keeps calling `refuseIrGenerator`, so gc stays byte-identical. Option 1 (refuse on
  gc at select as well and delete `refuseIrGenerator`) replaces this if the owner approves a gc change.
- **Front-end, `from-ast.ts`, net growth ≤ 0** (the eager-buffer code it replaces is larger):
  - `L2066`, under the option: `builder.setFuncKind("generator")`. After the destructuring preamble (`L2144-2146`) and before the body
    statements, emit `gen.start`.
  - `lowerYield` (`L10877`): `yield v;` / `yield;` emit `gen.yield { operand }` (result = sent value, `dynamic`;
    unused while the selector admits only the statement form). The `yield*` branch stays a selector refusal (#7851).
  - `lowerTail` generator arm (`L2816-2849`): `return v` lowers like an ordinary return (value coerced to
    `abi.returnType`), so no `gen.setReturn` / `gen.epilogue`.
  - The `lowerEarlyReturn` guard (`L13003`) stays (selection refuses early returns in B2).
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

  `async-prepare-ir.ts` `prepareSuspendingIrFunction` keeps calling the async profile. Async output must stay
  byte-identical (`check:prepared-bytes`).
- **Old eager-buffer kinds** (`gen.push`, `gen.epilogue`, `gen.yieldStar`, `gen.setReturn`): left in place. They are
  unreachable today (`refuseIrGenerator` throws first) and #7852 retires them before B2d (lead decision (C)).
- **Wiring into the Prepared producer loop** (`runtime-program-producers.ts`) is B2d's.

### Shape refusals: in the producer, not the selector

The plan review found the earlier refined selection table unreachable on every lane (gc sets no option, the ordinary
host-free selector refuses `generator-function` first, and the Prepared path does not run the selector), so it is
dropped. A shape the producer cannot take (`yield*`, a yield as an operand, control around a yield) returns
`body-shape-rejected` from the generator profile, the async precedent. from-ast already refuses default, rest and
optional parameters for every function (`from-ast.ts:1944`, `param-shape-rejected`).

### Shared design for B2d: native frame admission (folded from #7858)

- **Where.** `program/async-frame-setup.ts` `planAsyncFrameSetup` (85 lines; called from
  `program-physical-plan.ts:1229`, consumed in `program-consumer.ts`) plans only host frames
  (`planPreparedHostAsyncFrame`) for owners with an `asyncPlan`. It becomes the resumable-frame setup: per owner it
  picks the planner by target, host for gc async (unchanged), native for standalone. A standalone generator owner takes
  `planPreparedNativeGeneratorFrame`. A standalone async owner keeps today's refusal (`async frames do not support
  wasmgc:standalone`): no async hook is added (#7858). Renaming the module is not part of #7850 (it would touch the
  #3527 lane); its doc comment says it serves both kinds.
- **Dynamic frame values.** `scalar(type, where, "native")` (`prepared-async-frame-layout.ts:36-48`) gaps every
  non-`val` type. Standalone lowers an untagged `dynamic` to `resolver.resolveDynamic()`, a typed ref
  (`lower-generic.ts:4372-4381`), and `src/ir/program` has no resolver. So the layout keeps a symbolic `dynamic`
  carrier and the backend resolves it at reservation, checking that the ref is nullable and has a default. Host mode
  is unchanged.
- **Runtime attachment.** `runtime/intrinsic-preparation.ts:812` throws for a plan owner that is not
  `funcKind=async`, and the same module builds the `standalone-native-wasmgc` runtime that `authenticatedRuntime`
  checks. Both accept `funcKind: "generator"` (with `runtime/async-attachment.ts`).
- **Abort bodies.** `abort-bodies.ts` excludes a lowered generator owner, so an abort happens on the first resume, not
  at the call.
- **Consumer.** The consumer reserves and fills the native generator frame resource next to the host frames
  (`program-consumer.ts`), through the same ledger calls the kernel helper (`tests/helpers/native-prepared-frame-
  kernel.ts`) uses today. The kernel helper then becomes a thin test wrapper over the production path.

### Shared design for B2b/B2c: frame and backend reuse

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

`$IrGenerator` (shared base with a `resume` funcref) is **not** in B2a–B2d: it has no consumer before #7851's dynamic
dispatch, and its struct ↔ func-type recursion needs a rec-group reservation the ledger does not offer
(`module-reservations.ts:526-546` reserves only self-referential structs). #7851 adds it with its first user.

### Yield (measured above)

| After | Effect on the 150-row sync sample (seed 7850) |
|---|---|
| B1 (#7857) | none on the Prepared path (presentation stops generators first) |
| B2a–B2d (#7850, #7872–#7874) | none alone: presentation still refuses generator files |
| + #7848 (a) presentation | 32/150 rows move past the generator-body wall (about 170 of 803). Passes need #7851 for `.next()`; at most the 2/58 factory-only rows pass before it |
| + #7851 | the statement-level and no-yield rows become reachable; re-measure then |

### Acceptance criteria (B2a)

The acceptance of B2b–B2d is in their issue files; the frame tests listed there come from this design.

Correctness:
- `check:prepared-bytes` identical; gc `byte-diff-corpus --corpus sample` identical (no lane sets the lowering
  option); acorn M1/M2 unchanged.
- Existing async plan tests keep their main results, plus a golden test: `serializeIrAsyncPlan` and
  `hashIrAsyncPlan` of the #7849 fixtures are unchanged.
- `tests/issue-7850-generator-plan.test.ts`, verifier on synthetic plans:
  - a valid generator plan;
  - a missing or duplicate start suspend;
  - an await in a generator plan, and a yield in an async plan;
  - a `resolve` type that does not match `abi.returnType`.
- `tests/issue-7850-generator-producer.test.ts`, from source via `lowerFunctionAstToIr` with the lowering option and
  the generator profile:
  - zero yields; one yield; two yields with a live f64 spill;
  - a destructured parameter whose prologue lands in the entry state;
  - `yield*`, a yield operand and a yield inside `if` each return `body-shape-rejected`;
  - without the option, the same source still hits `refuseIrGenerator` (gc behaviour pinned).

Code quality:
- One liveness and one linear producer, shared by `await` and `yield` through the suspension profile. No generator
  copy of the split loop, `makeHelper` or the spill derivation.
- `generator-plan-abi.ts` mirrors `promise-plan-abi.ts` (file shape, report type); `generatorLoweringOption` sits next
  to `generatorSelectionOption`. Each new module is under 300 lines.
- `from-ast.ts`: net growth ≤ 0. Grants only for the switch arms and union lines of the two new kinds (`gen.start`/`gen.yield`), listed in the frontmatter.
- An adversarial review (CLAUDE.md IR rule 2) is recorded in the PR body.

## Risks and open questions

- **#3565 site 4.** #7850 does not restore a standalone path for it: site 4 runs on the ordinary pipeline, which keeps
  #7857's refusal. #7857's plan says so (corrected 2026-12-06).
- **Settled by the plan review.** The factory result fits the current Prepared wrapper ABI: the value wrapper is
  `$gen__value (param (ref null 23) externref) (result externref)`. Parameter-default prologues never reach the
  producer: from-ast refuses default, rest and optional parameters first (`from-ast.ts:1944`).
- **Prepared reachability for tests** (B2d): a declaration read as a value with typed
  parameters is refused, as is a module with no top-level code. B2d's end-to-end tests use untyped parameters and
  top-level code.
- **`promise.number.bridge` naming**: the generator reuses the provider for number boxing. A rename belongs to the
  dropped type rename.
- **#7855**: duplicate state ids can hang the liveness fixpoint. Generator producers number states densely, so they
  are not affected; the B2a verifier tests include no duplicate ids.
- **Ownership**: `async-linear-prepare.ts`, `prepared-async-frame-*` and the engine belong to the #1373b/#3527
  lanes. Post the producer profile on #7526 before the B2a PR, and the engine split before #7872's.

[#7848]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=7848-ir-standalone-native-generators
