---
id: 7848
title: "IR standalone native generators on the Prepared path"
status: ready
sprint: current
created: 2026-12-06
updated: 2026-12-25
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7354
related: [7188, 7838, 1373b, 3527]
---

# IR standalone native generators on the Prepared path

Scope: **sync `function*` only.** Async functions stay with
[#1373b](./1373b-ir-async-cps-lowering.md) and [#3527](./3527-ir-r7-ast-free-async-plan.md). Async generators
and `for await` are out of scope here, even though they are most of the measured bucket (below).

## Measurement

Source: nightly run 47597937260 "Test262 Sharded", head `aabc9132`, 2026-12-06, IR standalone
(`TEST262_COMPILER_PATH=ir`), 48,735 rows.

**Bucket.** 2,002 rows first stop on the presentation refusal *"complete synchronous numeric or Boolean function
declarations are required"* in files that declare generator or async functions.

| Declares | Rows |
|---|---|
| async generator declarations | 953 |
| generator declarations | 900 |
| async function declarations | 55 |
| mixes | 77 |
| other | 17 |

Top areas: `for-await-of` 599, `statements/async-generator` 268, `statements/generators` 233, class statement and
expression 230, `Iterator/prototype` 107.

**Local unlock probe.** A 150-row random sample of the 2,002 rows (selection: `random.seed(7828)` over the
bucket's path list; the list was kept at `.claude/worktrees/wtgen/.tmp/gen-sample.txt`, not committed). Run with the
CI chunk runner (`tests/test262-chunk-dynamic.test.ts`, same environment as the nightly lane).

| Run | pass | fail | compile_error |
|---|---|---|---|
| base | 0 | 0 | 150 (reproduces the nightly) |
| probe: non-exported generator/async declarations admitted as `slots: "none"` in `src/compiler/ir-program-presentation.ts` | 1 | 13 | 136 |

12 of the 13 fails abort with `generator X needs host-only env.__gen_create_buffer`. The next first stops of the 136:

| First stop | Rows |
|---|---|
| closure return annotation | 21 |
| `.next(...)` method call on externref not in slice | 17 |
| module binding has no exact typed storage | ~19 |
| unresolved parameter contract | 13 |
| class producers ([#7838]) | 14 |
| `ClassExpression` | 5 |
| others | small |

By path alone (a heuristic: the path names `async` or `for-await`), 91 of the 150 sample rows are async; at most
59 are reachable by this issue.

**Yield (estimate, not a measurement).** Presentation alone gives about +1/150 (about 13 rows of the corpus). A
native body plus a typed generator object move up to 30/150 to a later stage (about 400 of the 2,002); how many of
those become passes depends partly on the closures foundation.

## Root cause (base `256584da5b`)

1. **Presentation.** `src/compiler/ir-program-presentation.ts:377-391`: `ordinary` (L380-381) is false for an
   `async` or `*` declaration. A non-exported declaration without a primitive signature then reaches `gap()` (L386-391)
   instead of `slots: "none"` (L383-384). #7188 introduced `slots: "none"` (`InternalDeclaration`, L144-147).
2. **Body.** `src/ir/from-ast.ts` `refuseIrGenerator` (L1702-1715) is called **unconditionally** at L2065 for every
   generator on every target. Nothing calls `setFuncKind("generator")` (the only call is `"async"`, L2063), so the
   IR's eager-buffer generator path is unreachable on both the gc and the standalone lanes. That path is:
   - `lowerYield` (L10877, `gen.push`/`gen.yieldStar` at L10889-10939);
   - the generator arm of `lowerTail` (L2816-2849, `gen.setReturn`/`gen.epilogue`);
   - the `lowerEarlyReturn` guard (L12935);
   - the builder emitters (`builder.ts:1677-1730`);
   - the dialect kinds (`core/dialect/js.ts`, around L465 and L644);
   - the lowering arms (`lower-generic.ts:2642-2750`);
   - the runtime attachment (`runtime/generator-support.ts`, 216 lines);
   - the import hook (`integration.ts:4848`).

   The model is eager: the body runs to completion at the call and pushes into a host buffer, which is also wrong
   for lazy generators.
3. **Claim, then withdraw.** The ordinary selector admits a sync generator declaration (`select.ts:2221-2229`
   returns a bucket only for async generators and generator methods). `from-ast` then throws at build. The Prepared
   producer has no select stage for generators (`prepared-select-refusals.ts`), so the build error ends the program.
4. Legacy standalone has a native lazy `__GenState` state machine: `src/codegen/generators-native.ts` (6,332 lines)
   and about 12 `generator-*.ts` modules, on the frame ABI in `src/codegen/frame-core.ts`. That code is frozen (direct
   AST path) and is **not** the model to copy.

## Implementation Plan

### Design decision: one resumable-function plan for `await` and `yield`

The IR async path already has a backend-neutral suspension contract that fits a generator:

| Piece | Where | Generic today? | Gap for generators |
|---|---|---|---|
| State graph contract `IrAsyncPlan` (states, spills, handlers, `suspend`/`goto`/`branch`/`resolve`/`reject`/`complete`) | `src/ir/core/async-plan.ts` (158) | yes | `kind` is only `"async-function"`; the ABI is only Promise; the suspend terminator has `awaited` only; handlers are `"catch"` only |
| Plan verifier, liveness, canonical hash | `src/ir/analysis/async-plan.ts` (855) | yes | Promise-ABI checks are not keyed by kind |
| Spill storage `"ssa" \| "slot" \| "ref-cell" \| "receiver"` | `core/async-plan.ts:46` | yes | none |
| Frame layout: state, sent, mode, abrupt, error, params, spills, result | `src/ir/program/prepared-async-frame-layout.ts:93-130` | yes; this is the generator frame prefix | `authenticatedRuntime` (L62-91) requires `funcKind === "async"` and no handlers; `ref-cell` and `receiver` spills gap (L102-103) |
| Native frame plan and backend resource | `program/prepared-native-async-frame-plan.ts` (76), `backend/wasmgc/resources/prepared-native-async-frame.ts` (238) | async only | needs a generator sibling |
| Producers | `async-linear-prepare.ts` (610), `async-prepare-ir.ts` (1,091) | **straight-line only**: `isUnsupportedControl` (L62-86) refuses `if`, loops, `try`, `br.label`, `switch` | a generator needs suspension inside loops, `if` and `try` |

**Decision.** Generalise the contract in place into a *resumable plan* (`kind: "async-function" | "generator"`). Build
**one** AST-free structured-control splitter that both `await` and `yield` use. Do not add a parallel generator
state machine. The generator gets its own ABI and its own object representation, chosen for the IR, not legacy's
`__GenState` slot and closure ABI.

Duplicates this removes:
- `stateLiveness` and `sameValueSet` exist twice: `async-linear-prepare.ts:339-395` and `analysis/async-plan.ts:142-230`.
  The splitter keeps one copy, in `analysis/`.
- `prepareLinearSuspendingIrFunction` becomes the straight-line case of the splitter. It is folded into the splitter
  if `check:prepared-bytes` stays identical; otherwise a cleanup issue is filed and linked.
- `refuseIrGenerator` is deleted. The refusal moves to select.

### Representation

- **Generator object = its frame.** Each generator function gets a WasmGC struct type that is a subtype of one
  shared, non-final base `$IrGenerator`. The base has the frame-core prefix (state `i32`, sent, mode `i32`, abrupt,
  error) and a `resume` funcref of type `(ref $IrGenerator, i32 mode, externref sent) -> (externref value, i32 done)`.
  The subtype appends params and spills, so `frameLayout` gains a generator kind that puts `resume` before them.
  Dynamic dispatch (`.next` on a carrier value, for-of over `any`) is one `ref.test $IrGenerator` plus `call_ref`.
  Legacy instead keeps a type-switch per producer (`iterator-native.ts` `ITER_KIND_GENSTATE`); the IR does not copy it.
- **States.** `state` values: 0 = suspended-start, 1…n = suspended at yield *k*, then executing and completed. Resume
  in executing → `TypeError` (re-entrancy).
- **Factory.** Calling `g(a)` runs FunctionDeclarationInstantiation (parameters and defaults, which may throw now),
  allocates the frame with `state = 0`, stores `resume`, and returns the frame. The body runs only on the first resume.
- **Locals across yields.** The shared liveness puts values in the frame:
  - an SSA value live across a suspend → a `spill` field;
  - an IR slot used in more than one state → a `slot` field;
  - a closure-captured binding → a `ref-cell` field that holds the existing cell;
  - `this` and `arguments` → `receiver`.
  `frameLayout` drops its `ref-cell`/`receiver` gap for both kinds.
- **Terminators.**
  - The generalised `suspend` carries `cause: "await" | "yield"`. A yield suspend names the yielded value, the resume
    state and the resume value (the `sent` argument).
  - `resolve`/`reject` are renamed `return`/`throw`. The ABI gives them their meaning: Promise settlement, or
    `{value, done: true}` / rethrow.
  - `complete` stays.
- **Handlers.** `IrAsyncHandler.kind` gains `"finally"`.
  - Throw-mode resume inside a `try` region jumps to the `catch` handler. With no handler, the generator completes and
    rethrows.
  - Return-mode resume inside a `try … finally` jumps to the `finally` state with the pending completion in the
    `abrupt`/`error` fields. A `finally` that yields suspends normally.
  - The resume function wraps the dispatch in a `try_table` (`src/ir/try-table.ts`). An escaping exception sets
    `state = completed` and rethrows.
- **`yield*`.** A `delegate` terminator holds the inner iterator in a frame field. Each resume forwards mode and sent
  to the inner iterator:
  - `done` → continue at the resume state with the inner return value;
  - otherwise → suspend and pass the inner result's value through.

  A typed inner `$IrGenerator` resumes directly; any other iterable goes through the iterator-step contract (child C).
- **Typed value.** A new `IrType` `{ kind: "generator", yield, return, next }` (from `ctx.oracle`) lowers to
  `(ref $IrGenerator)`. One dialect instruction, `gen.resume { mode: "next" | "return" | "throw"; result: "object" |
  "step" }`:
  - `result: "object"` is used for `.next()`/`.return()`/`.throw()` and builds the IteratorResult as an ordinary open
    object (the spec requires `Object.prototype`);
  - `result: "step"` is used by for-of, spread and array destructuring and yields `(value, done)` without allocating.

  It is one parameterised arm, not two instructions. `[Symbol.iterator]()` on a generator value lowers to the
  identity.

Wasm shape of a resume (sketch):

```wasm
(func $g__resume (param $f (ref $IrGenerator)) (param $mode i32) (param $sent externref) (result externref i32)
  ;; state guard: executing -> TypeError; completed -> per mode {undefined|sent,true} / throw sent
  ;; start with mode return/throw -> complete without running the body
  (try_table (catch_all $escape)
    (loop $dispatch
      (br_table <state 0..n> (struct.get $g_frame $state (ref.cast $g_frame (local.get $f))))
      ;; state k: reload spills, run, then either
      ;;   yield:  store spills; state := k+1; return (value, 0)
      ;;   goto:   state := j; br $dispatch
      ;;   return: state := completed; return (value, 1)
    ))
  ;; $escape: state := completed; rethrow)
```

### Layering and modules

| Concern | Module | Layer | Change |
|---|---|---|---|
| Resumable plan contract | `src/ir/core/async-plan.ts` → `src/ir/core/resumable-plan.ts` | core | generalise in place (kind, suspend cause, handler kind, `return`/`throw`); generator ABI type next to the Promise ABI |
| Verifier and liveness | `src/ir/analysis/async-plan.ts` → `analysis/resumable-plan.ts` | analysis | kind-keyed ABI checks; the single liveness |
| Structured-control splitter | new `src/ir/passes/resumable-split.ts` | lowering (AST-free pass) | `if`/`while.loop`/`for.loop`/`labeled.block`/`br.label`/`switch`/`try`/`forof.*` → states; total over the kinds it lists |
| `gen.yield`, `gen.delegate`, `gen.resume` | `src/ir/core/dialect/js.ts` (re-exported by `nodes.ts`, dialect rule R1/R2) | dialect | replaces `gen.push`/`gen.epilogue`/`gen.yieldStar`/`gen.setReturn` (child D removes those) |
| Front-end | `from-ast.ts` `lowerYield` (L10877), `lowerTail` generator arm (L2816-2849), `lowerEarlyReturn` guard (L12935), L2065 | front-end | rewritten in place to emit `gen.yield` / plain `return`; no net growth of `from-ast.ts` |
| Selection | new `src/ir/generator-selection.ts`, sibling of `async-selection.ts` (83) | selection | one predicate used by `select.ts:2221-2229` and by `prepared-select-refusals.ts` |
| Frame plan | `program/prepared-async-frame-layout.ts` (kind parameter); new `program/prepared-native-generator-frame-plan.ts`, sibling of `prepared-native-async-frame-plan.ts` | program | reuses `FrameDeclarations` and `FrameOperations` |
| Emission | new `src/backend/wasmgc/resources/prepared-native-generator-frame.ts`, sibling of `prepared-native-async-frame.ts` | backend | resume function, factory, `$IrGenerator` base |
| Wiring | `src/ir/runtime-program-producers.ts:77` | program | generator case next to the async `prepareSuspendingIrFunction` call |

### Targets and refusal

- **gc (JS host): unchanged.** `generator-selection` refuses every generator when the target is not host-free, so the
  generator stays on legacy as today, and the gc bytes do not change. The legacy host buffer
  (`__gen_create_buffer`, `generator-eager-refusal.ts`) is not touched.
- **Refuse at select.** Every generator shape the splitter cannot represent is a named bucket in
  `generator-selection.ts`, checked before lowering, on both pipelines. B starts with these buckets:
  - `yield` inside a short-circuit or conditional operand;
  - `yield*` until child C;
  - generator methods ([#7838]);
  - generator expressions (`select.ts:2622`).

  No post-lowering `body-shape-rejected` arm exists for generators.

### Children (ids allocated by the lead, 2026-12-06)

| Child | Scope | Depends on |
|---|---|---|
| **A** [#7849](./7849-ir-resumable-plan-foundation.md) resumable-plan foundation | *Narrowed in #7849: the verifier split and one liveness only, no type rename (lead decision: six of the test files it touches fail on main). The generator contract fields and the splitter moved to B, where their first user lands.* Originally: generalise the contract and verifier (kind, `cause`, `finally` handlers, `return`/`throw`). Fold the duplicated liveness. Add `passes/resumable-split.ts` for structured control. The async producers keep their output (`check:prepared-bytes` identical). Fold `prepareLinearSuspendingIrFunction` into the splitter if the bytes stay identical. Coordinate the rename in #7526 (async files belong to #1373b and #3527). | — |
| **B1** [#7857](./7857-ir-generator-select-refusal.md) select-stage refusal | Host-free lanes (standalone, wasi, linear) refuse a sync `function*` at select (`generator-function`) instead of claiming it and withdrawing it at build. The gc lane is unchanged (known JS-host defect, left for the owner). PR #7909. | — |
| **(blocked)** [#7858](./7858-ir-native-frames-standalone-prepared.md) native frames in the standalone Prepared program | Blocked (lead decision, 2026-12-06): async rows reach it 0 times. The frame wiring moved into B2d (#7874), its only user. | #3527 |
| **B2a** #7850 generator plan contract | Generator plan kind and ABI, `cause`, `analysis/generator-plan-abi.ts`, verifier, generalised linear producer (suspension profile). Tested on synthetic plans and `lowerFunctionAstToIr`. | B1 |
| **B2b** [#7872](./7872-ir-prepared-frame-dispatch-split.md) engine split by concern | Byte-identical refactor of `emitPreparedFrame`: suspend arm split into `suspendHost`/`suspendNative`, entry builder and allocator check extracted; engine-output A/B harness covering every terminator kind. No seam (narrowed 2026-12-06: the seam goes to B2c with its second user). | — |
| **B2c-1** [#7873](./7873-ir-native-generator-frame.md) native generator frame | Extract the kind-neutral frame dispatch from the async engine and add the per-kind seam, with the generator engine as its second user. Tested on the native frame kernel. | B2a, B2b |
| **B2c-2** [#7886](./7886-ir-native-generator-frame-program-backend.md) program and backend layers | `frameLayout` generator kind, `authenticatedRuntime`/`primary` by kind, helper table in `frameMachinery`, generator frame plan and resource, adapter split, native `dynamic` frame carrier (from B2d). Split from B2c by lead decision, 2026-12-06. | B2c-1 |
| **D** #7852 retire the IR eager buffer (lands before B2d) | Delete the unreachable `gen.push`/`gen.epilogue`/`gen.yieldStar`/`gen.setReturn` kinds, their builder, verify (`runtime/verify.ts:1610-1620`, L2132, L2157-2159), lowering and dependency arms, `runtime/generator-support.ts`, `src/ir/generator-support.ts`, and the `integration.ts:4848` hook. It is its own reviewed change (CLAUDE.md: removing JS-host code is never opportunistic). It also renames `promise.number.bridge`, which generators reuse for number boxing (decided 2026-12-06). The gc bytes stay identical because the path is unreachable today. | B2a #7850 (from then on lowerYield no longer emits them) |
| **B2d** [#7874](./7874-ir-prepared-generator-admission.md) Prepared admission | Frame setup picks host or native per owner, runtime attachment for generator owners, `abort-bodies.ts` exclusion, host-free-only from-ast lowering option. End-to-end Prepared tests. Deletes nothing (D lands first). | B2c-2, D |
| **C** #7851 typed generator value | The `generator` IrType. `gen.resume` (object/step). `[Symbol.iterator]` identity. for-of/spread/array-destructuring over a typed generator. Native `%GeneratorPrototype%` next/return/throw for carrier values. `yield*` via `gen.delegate`. Give the iterator-step contract symbolic refs: today `forof.iter`/`iter.*` fail closed on the Prepared path (`prepared-component-dependencies.ts:624-630`). | B2d #7874 |
| **(a)** presentation, in #7848 itself | Admit non-exported **sync** generator declarations as `slots: "none"`: widen `ordinary` (`ir-program-presentation.ts:380-381`) to keep `async` excluded, and nothing else. | B, C |

### Acceptance criteria

Correctness:
- Re-measure the same 150-row sample (seed 7828, same runner and env) after each child. After (a), no row in the
  sync subset stops on the presentation refusal or on `env.__gen_create_buffer`, and pass + fail rises over the probe
  row above. Report the next first stops.
- Focused vitest (`tests/issue-7848*.test.ts`), compiled standalone through the IR, covering:
  - laziness (no body effect before the first `next`);
  - `next(v)` sent values;
  - `return`/`throw` at start, mid-body and after completion;
  - re-entrancy `TypeError`;
  - a yield inside `while`/`for`/`if`/`try…catch`/`try…finally`;
  - a `finally` that yields during `return()`;
  - a closure capturing a generator local;
  - for-of with `break` (IteratorClose → finally runs);
  - spread;
  - `yield*` over a generator and over an array.
- No pass → not-pass in the ES5 edition (`check:edition-ratchet`).
- `check:prepared-bytes` identical for non-generator programs. `scripts/byte-diff-corpus.mts` sample: gc output
  byte-identical.
- `check:ir-fallbacks`: the new select buckets are named; no unnamed growth.

Code quality:
- One resumable plan, one liveness, one splitter, shared by `await` and `yield`. No generator-only copy of frame
  layout, frame declarations or operations.
- Generator frame plan and backend resource have the same file shape and helper pattern as their async siblings.
- `gen.resume` is one parameterised arm.
- Each new module is under the loc budget with no grant. `from-ast.ts` and `select.ts` show no net growth beyond the
  delegation calls.
- An adversarial review (CLAUDE.md, IR rule 2) is recorded in each child PR.

## Overlap

| Issue | Boundary |
|---|---|
| [#7188] (in-progress, ttraenkler/js2-17 since 2026-10-28) | Owns internal-declaration presentation and `slots: "none"`. #7848 (a) only widens the `ordinary` predicate (L380-381) to admit sync generator declarations. It does not restructure #7188's capture or joins and does not edit #7188's plan. |
| [#7838] (claimed L7711) | Class-method generators and class producers. B refuses generator methods at select. #7838 reuses B's lowering when it admits them. |
| [#1373b], [#3527] | Async functions, async generators, `for await`. Child A changes the shared async-plan contract they own: coordinate in PR #7526 before the rename, and keep async output byte-identical. |
| [#2864] (claimed fable-es2015) | Legacy standalone generator carrier. Not touched. The IR does not share `__GenState`. |
| [#7284] | Async harness units. No code overlap. Its `$DONE` path is in many async-generator rows of the bucket, which stay out of scope. |

## Risks and open questions

- **The rename churns many files.** `asyncPlan` has 176 references in 59 files. Child A can rename the type and keep
  the field name for one commit, then rename the field mechanically. Its cost is agreed in #7526 first.
- **Async contract owners.** #1373b is in-progress (last update 2026-08-03) and #3527 is blocked. A concurrent edit
  to `core/async-plan.ts` needs a merge order.
- **Prepared iteration runtime (not verified).** Which native provider backs `__iterator`/`__iterator_next` on the
  Prepared path is unknown; `forof.iter` fails closed there today. Child C must measure this first.
- **`%GeneratorPrototype%` (not verified).** Whether the Prepared realm projects `%GeneratorPrototype%` and
  `%IteratorPrototype%` was not checked. `Iterator/prototype` (107 bucket rows) depends on it.
- **IteratorResult allocation** on every `.next()` is required by the spec. The `step` form avoids it for consumers
  only.
- **Closure dependency.** Realised passes depend partly on the closures foundation (21 sample rows stop on a closure
  return annotation).
- **Missing reference.** #7838's issue file is not on this base or on the `7711` branches. Its scope is taken from
  the lead's brief.

[#7188]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=7188-ir-only-presentation-internal-declarations
[#7838]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=7838
[#1373b]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=1373b-ir-async-cps-lowering
[#3527]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=3527-ir-r7-ast-free-async-plan
[#2864]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=2864-standalone-generator-carrier
[#7284]: https://js2wasm.loopdive.com/dashboard/issue.html?slug=7284-ir-async-harness-done-print-handle

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-12-06. The open points above are unchanged.
