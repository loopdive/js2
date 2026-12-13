---
id: 7874
title: "Admit native generators into the standalone Prepared program"
status: done
sprint: current
created: 2026-12-06
updated: 2026-12-13
completed: 2026-12-12
priority: high
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/claude-es2015-generators"
parent: 7848
depends_on: [7886]
# #7852 (retire the IR eager buffer) lands first; it has no issue file yet, so it is listed here, not in depends_on.
related: [7850, 7851, 7852, 7858, 7873, 7886]
# 2026-12-09: src/ir/from-ast.ts +2: a void generator's trailing `yield` in lowerTail's expression-statement arm (one
# branch beside the existing one; lowerYield is reused). src/ir/program-physical-plan.ts +18: `acceptedFrameSetup`,
# the one place a frame setup's refusal and a generator frame's TypeError-owner gap are decided, lifted out of
# planPhysicalSetup to keep that function inside its budget. 2026-12-13: +10 for `nativeErrorOwner`, the one
# statement of which substrate owns a native frame's errors, asked by the plan and by emission (review R2).
# program-consumer.ts shrinks: its frame reservation and fill moved to the new src/ir/program-frames.ts.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/program-physical-plan.ts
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

## Implementation Plan (2026-12-09, head `a9df2da8d`)

Probed on this head with a Prepared program per step (`.tmp`-style probe, deleted): the first refusal of
`export function* g(a) { ran = 1; yield a; return a; } g(1);` after each step. **M** = measured by that probe.

| # | Refusal met (M) | Where it is lifted | Reuse |
|---|---|---|---|
| 1 | `needs host-only env.__gen_create_buffer` | `program-source-units.ts`: `generatorLoweringOption(nativeDynamicLane(policy))` | #7850's option; gc and linear stay off |
| 2 | generator compiled as a regular function | `runtime-program-producers.ts`: a generator owner goes to `prepareLinearSuspendingIrFunction(fn, GENERATOR_SUSPENSION)`; a body it cannot split is `body-shape-rejected` | #7850's profile |
| 3 | `asyncPlan requires funcKind=async` (verifier, attachment, manifest) | `runtime/verify.ts`, `runtime/intrinsic-preparation.ts`, `program/runtime-manifest.ts` read `PLAN_FUNC_KIND` | #7886's table |
| 4 | `contradictory Promise contract` | the callable contract gains `generator?: IrGeneratorAbi`; `callablePlanAbi` builds it and `callablePlanAbiMismatch` authenticates it in `program/validation.ts` and in `primary()` (which replaces #7886's absence check) | one helper pair in `program/callable-results.ts`, three users |
| 5 | call result `f64` contradicts the declared `externref` | `sourceCallSignature` takes the callee's function kind: a generator call answers its generator object, a dynamic value | `preparedIrProgramCallableResults` |
| 6 | `async frames do not support wasmgc:standalone` | `program/async-frame-setup.ts` plans `planPreparedNativeGeneratorFrame` for a generator owner and keeps its input beside the plan (the backend resource re-plans from it) | #7886's planner |
| 7 | 6 native Promise inventory gaps | `program/native-promise-inventory.ts`: a generator plan and its number bridge are no Promise demand | — |
| 8 | `async ABI resource was not reserved` | `program-consumer.ts`: one `bindFrame` registers the struct and the auxiliaries of either frame kind; the generator arm reserves and fills through #7886's resource | `FRAME_AUXILIARIES` |
| 9 | bridges and the re-entrancy TypeError | new `backend/wasmgc/program/native-generator-frames.ts`: the lane demand (`demandsGeneratorFrames`) and the binding of the lane's `__box_number`, `__unbox_number`, `__js_undefined`, the substrate's `newTypeError` and the literal | `nativeStringLiteralInstrs`, the invocation substrate's errors |
| 10 | 3 presentation gaps (runtime, async, widening demand) | new `compiler/prepared-generator-frame-census.ts`: the frames' native-managed providers, resume functions and structs join the provider census | `physicalCallableMatches`, `canonicalProvider` |
| 11 | abort body of a generator contradicts its callers' signature | `program-source-units.ts`: a generator that owns a refusal is lowered without the generator option, so its abort body is the plain function it was before this issue (decision 6) | `AbortBodies.has`, `generatorLoweringOption` |
| 12 | `function* g() { yield 1; }` refused: a void generator's trailing `yield` | `from-ast.ts` `lowerTail`: the expression-statement arm calls `lowerYield` | `lowerYield` |

**Quality criterion.** No generator-only copy of a frame mechanism: the consumer registers both frame kinds through
one function, the plan-kind checks read `PLAN_FUNC_KIND`, the callable contract's plan ABI has one builder and one
comparison, and each new module holds one concern (what a generator frame binds from the lane; the frames' census
rows). Nothing changes for a program without a generator: the gc lane keeps `refuseIrGenerator`.

## Decisions (2026-12-09, lead away, no blocking questions)

1. **The generator object is the frame, as #7848 designs it, and it has no operations yet.** A generator call's
   result is typed `dynamic`, so a program can hold it, pass it, store it and compare it by identity (M). Typing the
   result as an opaque `externref` instead was tried and makes every program with a generator refuse (`box of a
   non-primitive value`, M), so nothing could be tested end to end. Until #7851 gives the realm an arm for the frame
   and the generator function its `prototype`, these operations on an **exported** generator differ from the spec
   (probed 2026-12-12 on this branch, one Prepared program each):

   | Operation | Here | Spec |
   |---|---|---|
   | `it.next()`, any property read, `"" + it`, `it + 1`, `"k" in it`, `for (k in it)` | Wasm trap (`unreachable`) | defined |
   | `Array.isArray(it)` | Wasm trap (`illegal cast`) | `false` |
   | `it.x = 1`, `delete it.x`, `Object.keys(it)` | throws | defined |
   | `g.prototype` | `undefined` | an object inheriting %GeneratorPrototype% |
   | `it instanceof g` | throws (no `g.prototype`) | `true` |
   | `it instanceof Object` | Wasm trap (`RuntimeError`; found by the 2026-12-13 review's probe) | `true` |
   | `Object.prototype.toString.call(it)` | `"[object Object]"` | `"[object Generator]"` |

   Correct today (M): the call is lazy, `typeof it === "object"`, `typeof g === "function"`, `g.length`, `g.name`,
   identity (`===`, storing in an array or object), truthiness, `it()` and `new it()` and `new g()` throw.

   Before this change the generator was an abort body (a function whose body is the run-time abort, because its
   lowering was refused: `needs host-only env.__gen_create_buffer`), so the program trapped at the call `g()` (M on
   base `90e6d1ed0`). No program that ran to its end changes. The last three rows answer wrongly without a trap; they
   are the reason the presentation step (decision 2) waits for #7851.
2. **Only an exported generator declaration reaches the frame.** A declaration that is not an export keeps the
   presentation refusal (step (a) of #7848, after #7851), so no test262 row changes verdict (measured below).
3. **The TypeError owner.** The frame takes the realm's substrate errors, or the invocation pack's without a realm; a
   program with neither is a physical-plan gap by name, not an emission failure.
4. **Deferred to #7851:** the end-to-end test that a frame-yielded number reaches `typeof … === "number"` (#7886
   finding 8) needs compiled code that resumes a frame. The binding it protects is by construction here: the frame's
   three bridges are the lane's own reservations (`nativeGeneratorFrameDependencies`), and the lane demand reserves
   them for a body that uses none (test 2 of the issue test compiles such a body).
5. **The 150-row sample of #7848** (`.claude/worktrees/wtgen/.tmp/gen-sample.txt`) was not committed and is not on
   this box. The same question is answered on a 300-file ES2015 generator subset drawn here (below).
6. **A generator that owns a lowering refusal keeps its abort body at the call (2026-12-12).** The scope line above
   ("an abort happens on the first resume, not at the call") was first implemented by taking generators out of
   refusal ownership. Measured on the 12 runnable test262 rows that export a generator, that turned 4 passes into
   compile errors: an empty body (`export function* g() {}`) is a lowering refusal (`Phase 1 expects at least 1
   statement`), and without an owner it refused the whole module. An abort on the first resume needs a frame for a
   body the producer cannot split (`prepareLinearSuspendingIrFunction` wants a `return` terminator and at least one
   suspend; tried, M: `generator-plan producer cannot represent the complete body`). So such a generator gets no
   frame: it is lowered as before this issue (no generator option), the abort is its whole body, and the program ends
   at the call, one step before the resume that would have run the refused body. No row is lost (below). The abort
   on the first resume is left to the producer work of #7851.
7. **A body the producer or the frame plan refuses still refuses the program.** That is this issue's scope line
   ("Shape refusals: `body-shape-rejected` in the Prepared producer"): a branch or a loop around `yield`, `yield*`, a
   default parameter (producer), a yielded string or object (frame plan, `unsupported scalar/domain mapping`).
   Before this change such an exported generator was an abort body and its module compiled. No test262 row is in
   this class (the 16 files that export a generator have an empty or a `return`-only body), but a module that
   exports such a generator and never calls it no longer compiles. Named for the lead: the producer's refusal runs
   after lowering, so turning it into an abort body needs either a select-stage predicate that is exact for the
   producer and the frame plan, or the structured splitter (#7848), which removes most of the class.

## Tests

`tests/issue-7874-prepared-generator-admission.test.ts`: end-to-end Prepared programs (laziness through a direct
call and through a function value, a number-yielding generator, the producer's named refusals, the abort body of a
generator that owns a lowering refusal, an empty-bodied exported generator, the presentation refusals) and the
contract helper pair. `tests/issue-7886-native-generator-frame.test.ts` and its helper now carry the generator ABI on
the owner's contract and check that a contract without it is refused.

## Review (2026-12-12)

The finishing agents' own review of the first agent's diff, by measurement and Node-agreement probes (they had
no tool to start a reviewer; the fresh-context review followed on 2026-12-13, below).

| # | Finding | Resolution |
|---|---|---|
| 1 | Taking generators out of refusal ownership lost 4 test262 passes (empty-bodied exported generators became whole-module compile errors), and the issue test asserted that behaviour ("refused at compile time under the abort policy too"). | Fixed: decision 6. The test now pins the abort body, the module that still runs, and the abort at the call. |
| 2 | `src/compiler/ir-program-presentation.ts` did not typecheck after main moved `asyncRuntime` off the core `IrFunction`. | Fixed: the predicate names `PreparedIrFunction`. |
| 3 | Decision 1 said every use of the generator object traps. Probes show three uses that answer wrongly without a trap (`g.prototype`, `instanceof`, `Object.prototype.toString.call`) and three that throw. | Documented in decision 1 with the probe table; not fixable before #7851. |
| 4 | A producer or frame-plan refusal of an exported generator refuses a module that compiled before. | Documented in decision 7; it is the issue's scope line, with no test262 row in the class. |
| 5 | `native-promise-inventory.ts` names `promise.number.bridge` inline as "no Promise demand". | Kept: the provider's rename belongs to #7852 (parent plan, child D); one use, one comment. |
| 6 | `program-consumer.ts` builds the frame fill context for every body, not only frame owners. | Kept: one object literal per function; hoisting it needs `fn` for the acceptance check. |

### Fresh-context adversarial review (2026-12-13)

A reviewer with fresh context got the diff and the plan, not the conclusions above. **Verdict: ready.** No bug: 31
Node-agreement probes agree with Node, and the gates pass. Its quality findings and their resolution:

| # | Finding | Resolution |
|---|---|---|
| R1 | `prepared-provider-census.ts` built the filter "not a leaf and not inline" twice. | Fixed: `nonInline` is computed once; the frame census takes it and `natives` is what the frames leave of it. |
| R2 | The owner of a generator frame's TypeError was decided twice: the plan tested `nativeInvocation \|\| realmRequirements`, emission picked `realm?.substrate ?? invocationPack`. | Fixed: `nativeErrorOwner(realm, invocation)` in `program-physical-plan.ts` states the precedence once. The plan asks it of the requirements (frame gap and exception-tag demand), emission of the reservations made from them. |
| R3 | `acceptedFrameSetup` reports the missing owner against the first generator only. | Rebutted, with the reason now in its doc comment: the owner is the program's, not a frame's, so its absence is one gap; a gap per generator would repeat the same refusal. |
| R4 | `program-frames.ts` typed `resourcesByBinding` ad hoc (`{ set(...): unknown }`). | Fixed: it is the consumer's `Map<IrBindingId, ConsumerReservation>` (type-only import). |
| R4b | Both new files start as `unmigrated` / `mixed-needs-split` in `compiler-boundaries.json`. | Rebutted: `program-frames.ts` is split out of `program-consumer.ts` and `prepared-generator-frame-census.ts` out of `prepared-provider-census.ts`, both rows of that same state; each moves with its parent (the rows' `nextBoundary` says so). Classifying them clean alone would misstate the layer they import from. |
| R5 | `native-promise-inventory.ts` names `promise.number.bridge` inline. | Kept until #7852 (finding 5 above). |
| R6 | `g() instanceof Object` ends in a Wasm `RuntimeError`. | An accepted abort, not a wrong answer: added to the decision-1 table. |

After these fixes the ES5 sample was run again on the branch: 0 lost (Result below).

## Result (2026-12-12, re-measured 2026-12-13)

Same-base runs on one box, base and branch one after the other: base = upstream main `53f3f9be5` (2026-12-12, after
#8037, #8040 and #8041), branch = that base merged plus this issue. `TEST262_COMPILER_PATH=ir`, standalone,
`TEST262_COMPILE_TIMEOUT_MS=240000` on both sides.

| Measurement | Base | Branch | Lost |
|---|---|---|---|
| test262, 300-file ES2015 generator subset (`language/**/generators`, `yield`, `GeneratorPrototype`, …) | 41 pass, 259 compile_error | 41 pass, 259 compile_error, no error text changed | 0 |
| test262 ES5 sample (700) | 611 pass, 26 fail, 63 compile_error | 611 pass, 26 fail, 63 compile_error, no error text changed | 0 |
| test262, every file that exports a generator (16 in the corpus, 12 runnable rows; base `90e6d1ed0`, 2026-12-12) | 7 pass, 5 compile_error | 7 pass, 3 compile_error, 2 fail | 0 |
| Prepared byte identity, 805 proving programs (`scripts/prepared-byte-identity.mts`; base `90e6d1ed0`) | — | identical outcome on every row | 0 |
| test262 ES5 sample (700), branch re-run 2026-12-13 after the review fixes, against the same base run | 611 pass, 26 fail, 63 compile_error | 611 pass, 26 fail, 63 compile_error, no status or error text changed | 0 |

The review fixes are a refactor of the census filter, the error-owner choice and one type; the generator subset was
not run again after them (the issue test and #7886's test pass). The ES2015 1,000 sample was not run: the 300-file subset shows no row changes, and no generator that is not an
export reaches the new code (decision 2).

- The byte identity run was made before the fix of finding 1. That fix changes only how a generator declaration is
  lowered, and the corpus holds no `function*` (0 matches in `tests/fixtures/prepared-proving-programs.json`).
- The 2 rows that move from compile_error to fail (`instn-named-bndng-gen.js`, `instn-named-bndng-dflt-gen-named.js`)
  now compile and trap at `.next()` (decision 1).
- No test262 row passes that did not pass before: nothing in compiled code can resume a frame until #7851, and a
  generator declaration that is not an export keeps its presentation refusal (decision 2).

Gates: loc, func, coercion, oracle ratchet, dead exports, compiler boundaries, lint, typecheck.
