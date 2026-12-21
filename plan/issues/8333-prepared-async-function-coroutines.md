---
id: 8333
title: "Prepared IR path: async functions as coroutines over the native generator frame, with Await on the realm's promises (§27.7)"
status: in-review
assignee: ttraenkler/claude-es2018-async
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: async-functions
goal: ir-full-coverage
sprint: current
related: [8038, 8071, 8123, 7354]
# 2026-12-21 (#8333): from-ast.ts +25. The coroutine arm sits where the generator arm sits, in the closure body's
# lowering (`liftClosureBody`), and `lowerSuspension` is `lowerYield`'s value half, now shared with `await`; both read
# from-ast's own expression lowering and boxing. The start itself lives in `async/generator-closures.ts`.
# native-realm-catalog.ts +13: Await's two rows are catalog rows and the catalog is the one module that lists rows;
# they are built by the helper the Promise family's anonymous built-ins now share (`abstractFunctionRows`) and
# appended after the last row so that no earlier row moves.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8333 — async functions on the Prepared path: the shared coroutine and Await driver

## Problem

On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) no dynamic async function runs. Probes on main
`f7a235c5` (2026-12-21, `.tmp/probe.mts`, one Prepared script per probe behind the runner's `print` prelude):

| Shape | Refusal |
|---|---|
| `async function f(a) { … }` (declaration) | presentation: "complete synchronous numeric or Boolean function declarations are required" |
| `var f = async function (a) { … }`, `async () => 1` | from-ast: "module-level closure binding 'f' not in module-init Slice 2 scope" |
| `{ async m() { … } }` | from-ast: "closure must have a return type annotation" |
| class `async m() {}` | class selector: "has an async method, which the Prepared path does not define yet" |

Sync generators (`function*`, #8038 and children) and promises with the realm's job queue (#8071, #8091, #8096) do
run. The official IR run on main `16b7a835` (2026-12-21) has ES2017 at 138/690 and the ES2018 async-iteration
cluster (async methods, async generators, for-await-of) at 0/3,396; every file of both needs an async function body
that suspends at `await`.

## Implementation Plan

This issue is the shared frame only: an unannotated async function expression, arrow or object-literal method as a
function value. Declarations and ES2017 breadth are Session E's on top of it; class async methods, async generators
and for-await-of are follow-up issues of this lane.

An async function is a **coroutine over the native generator frame**, not a second frame engine:

- **Front end** (`src/ir/async/generator-closures.ts`, the module that already ends a generator closure with its body
  unit): an async function's closure binds its entry as a generator's does, lifts the body as a generator body unit
  and returns `IR_DYN_ASYNC_START(coroutine)` instead of the generator object. In that unit `await x` is the frame's
  suspension with `x` (`gen.yield`): `lowerSuspension` in `from-ast.ts` is the one value-suspension lowering for
  `yield` and `await`. `isAsyncFunction` sits beside `isSyncGeneratorFunction` (`generator-selection.ts`).
- **Legalization** (`src/ir/program/dynamic-async-functions.ts`, new, beside `dynamic-promise-finally.ts`):
  AsyncFunctionStart (§27.7.5.1) and Await (§27.7.5.3) written with the promise family's builders. Two anonymous
  built-ins, `%AwaitFulfilledFunctions%` and `%AwaitRejectedFunctions%` (rows of `PROMISE_ABSTRACT_FUNCTIONS`, so the
  catalog and the held set follow), are bound over `[coroutine, resolve, reject]`; each resumes the frame
  (`js.object.generator-resume`) in `next` or `throw` mode. A completed frame resolves the promise, a throw rejects
  it, a suspension awaits: PromiseResolve(%Promise%, value), then PerformPromiseThen without a capability.
- **Reuse / duplicates removed:** `performThen`'s tail becomes `reactTo` (PerformPromiseThen steps 9-12), which `then`
  and Await share; a reaction without a capability (§27.2.2.1 step 1.f) is the one new case of `reactionJob`;
  `promiseFunction`, `createResolvingFunctions`, `promiseResolve`, `attempt`, `callWith` are used as they are. No new
  runtime body, no new contract callable, no backend change; the typed async-plan producer is not touched.
- **Selection:** `allDynamicClosure` (`source-dynamic-contracts.ts`) admits an async function that is no generator;
  `programObjects` holds the generator and promise families for it.

Ticks: an `await` of a native promise takes one job (PromiseResolve answers the promise itself, its reaction job
resumes the frame); `await` of a non-promise one job; of a thenable three (NewPromiseResolveThenableJob). The tests
compare job order with node.

**Acceptance**

- correctness: `tests/issue-8333.test.ts` prints as node for: return value and adoption of a returned thenable,
  await of a value / native promise / thenable / rejected promise (caught by `try`), a throw before and after the
  first await, both resumption modes at top level (a rejection thrown into the frame that it does not catch rejects
  the function's promise), interleaving order of two async functions against plain reactions;
- no lost pass on ≥150 files of the ES2018 passing list and an ES5/ES2015/ES2017 slice (census, before/after);
- code quality: no second suspension lowering (`lowerSuspension` is the only one), no copy of PerformPromiseThen,
  the closure start has one body (`lowerGeneratorClosureStart`) for generators and coroutines.

### How an async generator will tell `await` from `yield` (review finding Q3)

Here both are the frame's one untagged suspension (`lowerSuspension`), which is sound only because a frame has one
kind: a generator's every suspension is a `yield`, a coroutine's an `await`. An async generator's frame has both, so
its PR adds the tag where `yield*` already has one: `gen.yield` carries `delegation` for a `yield*` (#8139) and the
step's completion says so (`STEP_COMPLETION.delegated`, read by `js.object.generator-delegated`). An `await` in an
async generator gets the same treatment: a `gen.yield` marked as an await, a `STEP_COMPLETION.awaited` the step
records, and a `js.object.generator-awaited` read beside `-done` and `-delegated`. The driver of this issue (`resume`
in `dynamic-async-functions.ts`) then has three outcomes instead of two: awaited (Await and resume, as now), yielded
(settle the head request with an iterator result) and done (settle it with `done: true`). `return` in an async
generator awaits its operand first, so it is an await suspension followed by the completion.

## Result

Measured with the lock-free census (`scripts/ir-census/prepared-census.mts --harness real --jobs 3`, 2026-12-21) on
two frozen trees: base `f7a235c5be` (origin/main) and this branch at `edd5be4d60` (after the review fixes). Sample:
510 files, namely 160 random files of the ES2018 passing list plus 350 files of ES5/ES2015/ES2017 function, method,
arrow, generator, Promise and async-function directories (`.tmp/s_guard.txt`); 201 of them are negative tests the
census skips.

| | base | first push `24bb907b3c` | head `edd5be4d60` |
|---|---|---|---|
| pass | 189 | 211 | 203 |
| fail | 23 | 32 | 35 |
| compile_error | 94 | 63 | 68 |
| crash | 3 | 3 | 3 |

- Against base 14 files gained, **0 lost**. The first push had gained 22; the 8 it no longer gains have default
  parameters, refused since the review until a throw of the binding can reject the promise.
- 12 files moved from a compile refusal to a run-time failure; none passed before. By cause: 6 default-parameter
  files (the refusal is the function's run-time abort); 2 direct `eval` in an async body; 2 `AsyncFunction`
  constructor/prototype reads (#8368); 2 an async arrow inside an async function that reads the parent's `arguments`
  or reassigns the function name.
- Byte identity: 14 programs without async code (promise, generator, class, collection programs) have the same
  module sha256 on base and head.
- The official vitest runner was not used for this PR: another lane's run held its machine-wide lock.

Known limits:

- an async **declaration** and a class async method are not admitted here (declarations: the ES2017 lane; class
  methods, async generators and for-await-of: follow-up issues of this lane);
- refused by name: an async function whose parameter binding can throw (a default, a pattern), because its entry
  binds before the frame starts and the throw would leave the call instead of rejecting the promise (§27.7.5.1);
  and `for await`, which would otherwise run as a sync `for…of`;
- **silent, with its own issue (#8368):** an async function's [[Prototype]] is %Function.prototype%, not
  %AsyncFunction.prototype%, so `Object.prototype.toString`, `@@toStringTag` and `constructor` answer as for an
  ordinary function;
- what a generator frame cannot hold yet, a coroutine cannot either: a closure created in the body that captures a
  written local, and an indexed `arguments` object (open generator PRs #8387 and #8383 of the ES2015 lane).

A program without an async function is byte-identical to main: Await's closures are rows of their own
(`AWAIT_FUNCTIONS`, appended after the catalog's last row, held only where the start of an async function names
them, the `asyncFunction` realm family), and a reaction without a capability is asked for only in such a program.
A call reads no `prototype` of the function: the coroutine's frame starts from a null-prototype object.

`tests/issue-8333.test.ts` (6 programs, compared line by line with node, so job order is checked): return values and
thenable adoption; one job for `await` of a value or a native promise and three for a thenable; two interleaved
coroutines; throws before and after the first `await`; a rejection thrown into the frame in throw mode, caught,
rethrown and run through `finally`; a native promise's `then` is not read and its `constructor` is read once.
