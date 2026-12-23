---
id: 8071
title: "Prepared IR path: promise states, resolving functions, then/catch and the realm's job queue (§27.2, §9.5)"
status: done
completed: 2026-12-16
assignee: ttraenkler/claude-ir-promise-jobs
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8040, 7933, 8039, 7560, 7557, 7354]
loc-budget-allow:
  # 2026-12-16 (#8071): the two hidden resolving-function rows (`promiseRows`, in `proxyRows`' shape) and the
  # `NATIVE_MEMBERS` entry of %Promise.prototype% sit beside the other families' rows; the catalog's private row
  # builders (`callable`, `familyRows`) are not exported.
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-16 (#8071): the promise family's rows and dependencies join the table beside PROXY_ROWS (import,
  # interface `extends`, spread): the module only lists the families.
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8071 — Promise behaviour on the Prepared path (second slice)

## Problem

#8040 made `Promise` a realm constructor family with its observable shape; a promise itself is not modelled, so
`new Promise(executor)` with a callable executor is the run-time abort "new Promise(executor) needs the realm's promise
states and job queue", and `then`/`catch` are the built-in caller's abort. test262's async files (`flags: [async]`,
221 of the 399 ES2015 files under `built-ins/Promise/`) report through `$DONE` → `print` → `console.log` into the
native stdout sink, which the worker reads after it drains the module (`scripts/test262-native-drain.mjs`); the
Prepared census did not run them at all (status `compiled`).

Measured before coding (census `--harness real --jobs 1 --timeout-s 240`, main 0af7bfaa, 2026-12-16, the 300 files of
#8040's `sub300` with this issue's census, which runs async files as the worker does): see `## Result`.

## Implementation Plan

Target structure, each piece beside its siblings:

- **Runtime, one module** `src/runtime/wasmgc/values/realm-promise-bodies.ts` (beside `realm-collection-bodies.ts` and
  `proxy-realm-bodies.ts`): the promise carrier `$RealmPromise`, an ordinary object (extensible layout, the
  collection's shape) with `[[PromiseState]]`, `[[PromiseResult]]` and `[[PromiseReactions]]` (an argument vector),
  and the realm's job queue (one global holding an argument vector of jobs). Bodies: create (pending, over
  %Promise.prototype%), state (-1 for a value that is no promise: IsPromise and the state in one read), result, settle
  (stores state and result, answers the reactions and drops them), react (appends a reaction), claim (an
  `[[AlreadyResolved]]` record is an empty argument vector: its claim tests its length and sets it to 1), enqueue-job
  (creates the queue on first use) and take-jobs (answers the queue and clears the global).
- **Backend** `src/backend/wasmgc/resources/native-realm-promises.ts` (beside `native-realm-collections.ts`,
  `native-realm-proxies.ts`): `usesPromises`, the reservation of the carrier and the queue global, `PROMISE_ROWS`.
  `native-realm.ts` and `native-source-objects.ts` add the family where the collections and proxies sit.
- **Contracts**: `js.object.create-promise`, `js.object.promise-{state,result,settle,react,claim}`,
  `js.object.{enqueue-job,take-jobs}` in `ordinary-object-callables.ts` and the manifest's two lists.
- **IR legalization**, two modules by concern: `src/ir/program/dynamic-promise.ts` (the #8040 module grows from the
  constructor's TypeErrors to the constructor, the resolving functions' bodies, `then` and `catch`) and
  `src/ir/program/dynamic-promise-jobs.ts` (CreateResolvingFunctions, settling, reaction and thenable jobs, the drain
  loop):
  - `new Promise(executor)`: create, CreateResolvingFunctions, Call(executor) inside an IR `try` whose catch calls
    reject (§27.2.3.1 steps 8-10).
  - CreateResolvingFunctions: resolve and reject are bound functions (`js.closure.bind`, #7560) of two hidden catalog
    built-ins, `%PromiseResolveFunctions%` and `%PromiseRejectFunctions%`, over the record `[promise,
    alreadyResolved]`, with `name` "" and `length` 1 (`js.object.init-function`, as `bind` seeds its own). A call of one
    is the built-in caller's bound rung, then the hidden built-in's identity rung, which runs §27.2.1.3.1/2 (resolve:
    self-resolution TypeError, non-object or non-callable `then` fulfils, a thenable enqueues
    NewPromiseResolveThenableJob).
  - FulfillPromise / RejectPromise / TriggerPromiseReactions: settle, then one reaction job per reaction.
  - `then` (§27.2.5.4): IsPromise's TypeError; SpeciesConstructor where `constructor` is `%Promise%` or `undefined`;
    any other constructor is the run-time abort by name (NewPromiseCapability of a constructor other than %Promise%);
    PerformPromiseThen. `catch` (§27.2.5.1) is Invoke(promise, "then", undefined, onRejected) on an object; a nullish
    receiver is ToObject's TypeError; another primitive (GetV through its wrapper prototype) is the run-time abort.
  - Jobs are argument vectors `[kind, …]`; `drainJobs` is the loop the module-init's last helper call is written as:
    take the queue, run each job (a reaction job: the handler inside an IR `try`, then the capability's resolve or
    reject; a thenable job: `then` called with fresh resolving functions inside a `try` whose catch rejects), until the
    queue stays empty.
- **Front end** `src/ir/module-init-chunk-lowering.ts`: the initializer of a program that holds the Promise family ends
  with the helper call `__ir_realm_drain_jobs` (resolver answer `realmJobs`, as `realmBuiltinCaller`): the jobs run
  when the script is done (§9.5 HostEnqueuePromiseJob with an empty execution context stack), before the worker reads
  the stdout sink.
- **Catalog**: the two hidden built-ins (`%ThrowTypeError%`'s shape: a callable row no property reaches), held with the
  Promise family; `callsBuiltinsThroughValues` and `bindsFunctions` include the family, so a program holding it has the
  built-in caller and the bound-function rung. `then`/`catch` get identity rungs, held where the source reads their
  names as values (`familiesOfMethodValue`, gated on the family as %GeneratorPrototype%'s methods are); `then`'s is
  also flagged `realmCalls` (a job calls `then` as a value even where the source never reads it as one).
- **Shared helpers**: `operand` moves from `dynamic-collections.ts` to `dynamic-realm-calls.ts` beside a new
  `vectorOf` (the argument-vector literal `dynamic-function-operations.ts` wrote inline) and `attempt` (the IR `try`
  both Promise modules write); `bind`'s seeding of a bound function becomes `seedBoundFunction`, which
  CreateResolvingFunctions calls too (bind's output is byte-identical); the legalization's
  helper-call dispatch becomes one table (`HELPER_ALGORITHMS`) instead of an `if` per helper, which also keeps
  `legalizeDynamicValues` inside its function budget.
- **Census** `scripts/ir-census/prepared-census.mts`: an async file runs as the worker runs it (drain, stdout markers,
  `asyncRowVerdict`), so the census measures the async half of the family.

Reuse: the bound function (record, `[[Call]]` rung) for the resolving functions; `callbackCall`/`callSpliced` for
every Call; `getNamed`, `typeErrorAnswer`, `holds`, `identityTest`, `builtinMethodChain`; the argument vector
(`js.closure.vector`, `argumentOf`, `argumentCount`) as reaction, job and record storage, so the runtime adds no list
type; the collection carrier's construction (`createRealmCollection`'s prefix) for the promise object.

Refused by name (run-time abort):

- NewPromiseCapability of a constructor other than %Promise% (a subclass, a species): "a promise capability of a
  constructor other than %Promise%".
- `Promise.prototype.catch` on a primitive other than null/undefined: "Promise.prototype.catch on a primitive".
- The statics (`Promise.resolve`, `reject`, `all`, `race`, …) stay the compile refusal of the identity-only row (next
  slice), and `finally` stays the caller's abort.

Acceptance:

- Correctness: `tests/issue-8071-prepared-promise-jobs.test.ts` agrees with node on the order of reactions and
  thenable jobs, the resolving functions' shape and once-only behaviour, the executor's throw, `then` on a non-promise
  (TypeError), `catch`, and chaining through returned values and thrown errors.
- No ES5 pass is lost (1,200-file sample `/home/user/lanes/s5.txt` against `/home/user/lanes/s5-main.fixed.jsonl`).
- Code quality: one runtime module for the promise slots and the queue; one legalization module for the family; no new
  list type and no new call mechanism (resolving functions are bound functions, jobs and reactions are argument
  vectors); programs that do not name `Promise` compile byte-identically.

## Result

Landed as planned. Tests: `tests/issue-8071-prepared-promise-jobs.test.ts` (node agreement on reaction and thenable
job order, throws, once-only resolving functions, self-resolution, the functions' shape, `then` on a non-promise, the
other-constructor abort); `tests/issue-8040-prepared-promise.test.ts` now names `finally` as the caller's abort, since
`new Promise(executor)` and `then` run.

Measured 2026-12-16 with `scripts/ir-census/prepared-census.mts --harness real --timeout-s 240` (async files now run
and drain, as the worker does):

| Set | Base (main 0af7bfaa) | Branch | pass→not-pass |
| --- | --- | --- | --- |
| 300-file `built-ins/Promise/**` sample (#8040's) | 12 pass / 102 fail / 186 compile error | 82 pass / 32 fail / 186 compile error | 0 |
| ES5 guard, 1,200 files (`s5.txt` vs `s5-main.fixed.jsonl`) | 978 | 988 | 0 |

The census change alone does not move the base numbers: base was measured with it too.

After the review follow-ups and the merge of main 6a15c561 (with the generator objects, #8038), 2026-12-16: the
Promise sample is again 82 pass / 32 fail / 186 compile error (0 lost against the branch before), and the first 300
files of `s5.txt` pass 242 against 240 in `s5-main.fixed.jsonl`, 0 lost.

What blocks the rest of the Promise sample (branch census buckets):

- 144 compile refusals and 12 run-time aborts: `Promise.all`, `resolve`, `race`, `reject` are not reachable yet (the
  identity-only row): the statics are the next slice, as function objects over the same capability and job machinery.
- 23: the ordinary descriptor plan (`body-shape-rejected`); 11: `%Promise%` own keys after `verifyProperty`
  (`Symbol.species`); 4: `class … extends Promise` (subclass capabilities); 5: nested `var` in module-init.

Review follow-ups (2026-12-16): a direct eval's code is lowered through the completion path, which writes no drain:
the jobs it enqueues go to the realm's one queue and run in the script's drain after the script, as §9.5 asks (no job
runs while the script's execution context is on the stack); pinned by the eval case of the test. A Promise constructed
through a value (`var X = Promise; new X(f)`) is the built-in caller's named abort "call through a value of a built-in
the realm cannot call". A function an eval creates that reads an outer binding traps on main already (unrelated to
promises).

Refused by name, as planned: the capability of a constructor other than %Promise%, `catch` on a non-nullish primitive,
`finally` (the caller's abort), the statics (compile refusal). Next slice: the statics, NewPromiseCapability over any
constructor (subclass, species), `Promise` constructed through a value (the caller's [[Construct]] of the realm
constructor), and `catch`/`finally` through GetV.
