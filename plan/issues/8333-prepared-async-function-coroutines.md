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
# 2026-12-21 (#8333): from-ast.ts +34. The coroutine arm sits where the generator arm sits, in the closure body's
# lowering (`liftClosureBody`), and `lowerSuspension` is `lowerYield`'s value half, now shared with `await`; both read
# from-ast's own expression lowering and boxing. The start itself lives in `async/generator-closures.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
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

## Result

Measured with the lock-free census (`scripts/ir-census/prepared-census.mts --harness real --jobs 3`, 2026-12-21) on
two frozen trees: base `f7a235c5be` (origin/main) and this branch at `24bb907b3c`. Sample: 510 files, namely 160
random files of the ES2018 passing list plus 350 files of ES5/ES2015/ES2017 function, method, arrow, generator,
Promise and async-function directories (`.tmp/s_guard.txt`); 201 of them are negative tests the census skips.

| | base | this branch |
|---|---|---|
| pass | 189 | 211 |
| fail | 23 | 32 |
| compile_error | 94 | 63 |
| crash | 3 | 3 |

- 22 files gained (async arrow 9, async function expression 10, object async method 3), **0 lost**.
- 9 files moved from a compile refusal to a run-time failure; none passed before. By cause: 3 need a throw of the
  parameter binding (a default's) to reject the promise instead of throwing from the call; 2 direct `eval` in an async
  body; 2 `AsyncFunction` constructor/prototype reads; 2 an async arrow inside an async function that reads the
  parent's `arguments` or reassigns the function name.
- The official vitest runner was not used for this PR: another lane's run held its machine-wide lock.

Known limits, all refused or failing by name, none silent:

- an async **declaration** and a class async method are not admitted here (declarations: the ES2017 lane; class
  methods, async generators and for-await-of: follow-up issues of this lane);
- a throw while binding parameters leaves the call instead of rejecting its promise (§27.7.5.1 via
  FunctionDeclarationInstantiation), follow-up;
- what a generator frame cannot hold yet, a coroutine cannot either: a closure created in the body that captures a
  written local, and an indexed `arguments` object (open generator PRs #8387 and #8383 of the ES2015 lane).

`tests/issue-8333.test.ts` (6 programs, compared line by line with node, so job order is checked): return values and
thenable adoption; one job for `await` of a value or a native promise and three for a thenable; two interleaved
coroutines; throws before and after the first `await`; a rejection thrown into the frame in throw mode, caught,
rethrown and run through `finally`; a native promise's `then` is not read and its `constructor` is read once.
