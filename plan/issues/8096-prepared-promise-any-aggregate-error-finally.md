---
id: 8096
title: "Prepared IR path: AggregateError, Promise.any and Promise.prototype.finally (§20.5.7, §27.2.4.3, §27.2.5.3)"
status: done
completed: 2026-12-16
assignee: ttraenkler/claude-ir-promise-any
created: 2026-12-16
updated: 2026-12-17
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8091]
related: [8091, 8071, 8040, 7354]
loc-budget-allow:
  # 2026-12-16 (#8096): AggregateError is a row of the Error family's own list, so `errorRows` builds it beside the
  # NativeErrors (its length 2 and IterableToList requirement); the catalog's private row builders are not exported.
  # 2026-12-17 (review): the ES5 constructors are their own list, so AggregateError's selector is appended last and
  # no ES5 selector moves. +15 lines over main b27c8a29.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8096 — AggregateError, Promise.any and Promise.prototype.finally on the Prepared path

## Problem

After #8091 (PR #8196, branch `claude/ir-promise-statics`, not yet merged) `Promise.any` was the identity row's compile
refusal (`Promise.any is not reachable on this path yet`), `Promise.prototype.finally` the realm's run-time abort
("call through a value of a built-in the realm cannot call"), and the realm had no AggregateError: the global read was
no realm constructor.

**Base.** This branch is based on `origin/claude/ir-promise-statics` (0b7b2e0b, #8091), because Promise.any is one
more row of that PR's combinator; it goes to the queue only after #8196 lands (merge `origin/main` then).

Measured before coding (census `scripts/ir-census/prepared-census.mts --harness real --jobs 2 --timeout-s 240` on
0b7b2e0b, 2026-12-16): see the Result table's Base column (`built-ins/Promise/any/**` 1 / 94 pass,
`built-ins/Promise/prototype/finally/**` 6 / 30, `built-ins/AggregateError/**` and the whole `built-ins/Promise/**`).

## Implementation Plan

Target structure, each piece beside its siblings:

- **Catalog** (`native-realm-catalog.ts`): AggregateError joins `NATIVE_ERROR_CONSTRUCTORS` as its last entry, so
  `errorRows` builds its constructor (length 2, [[Prototype]] %Error%) and prototype ([[Prototype]]
  %Error.prototype%, `name`, `message` "") exactly as the NativeErrors', `js.object.create-error` takes its selector,
  and the Error family's requirements hold it only where the program names it or creates one (no `base` change).
- **Error construction** (`dynamic-error-constructors.ts`, the family's module): `AggregateError(errors, message)`
  reuses the message path of `X(message)` (`errorWithMessage`), then IterableToList through `forEachIterated` and
  `defineIndex`, and the non-enumerable `errors`. `aggregateError(errors)` is the one helper Promise.any uses.
- **Promise.any** (`dynamic-promise-statics.ts`): one more row of `HANDLERS` (`["resolve", anyRejectElement]`) and of
  `STATIC_ALGORITHMS`; the collecting combinators share `settleWhenDone`, which resolves `all` / `allSettled` with
  their values and builds `any`'s AggregateError (thrown at the loop's end, IfAbruptRejectPromise; passed to the
  capability's `reject` in the element function). The element functions stay one parameterised algorithm.
- **finally** (`dynamic-promise-finally.ts`, new, beside the statics): the method over SpeciesConstructor and
  `invokeThen`, and its four closures as anonymous built-ins (`promiseFunction`, rows in
  `PROMISE_ABSTRACT_FUNCTIONS`). PromiseResolve(C, x) is split out of `Promise.resolve` (`promiseResolve`) and
  SpeciesConstructor moves from `dynamic-promise.ts` to `dynamic-promise-capability.ts`, so `then` and `finally`
  share them without an import cycle.
- **Shared contract** (`promise-members.ts`): `any` in `NATIVE_PROMISE_STATICS`, `finally` in
  `NATIVE_PROMISE_METHODS`, five anonymous built-ins. `descriptor-word.ts`: `NON_ENUMERABLE_DATA_DESCRIPTOR`, which
  the arguments object body already computed inline.

Reuse: the combinator, `HANDLERS`, `elementRecord`, the element-function algorithm, `promiseFunction`,
`invokeThen`, `callCapability`, `forEachIterated`, `defineIndex`, `namedKey`, the Error family's create path.
Removed duplicates: `defineElement`'s inline `indexKey` + `define-data` (now `defineIndex`), the arguments body's
inline non-enumerable word.

Refused by name: an `errors` / `Promise.any` iterable other than a realm array (the for-of run-time abort);
`AggregateError` with a third argument (`options.cause`), as the other Error constructors with their second; a
built-in constructor other than %Promise% as C (#8091's). `Promise.try` and `withResolvers` stay the compile refusal.
Not in this slice: `%Promise%[@@species]` as a catalog accessor (16 `verifyProperty` files).

Acceptance:

- Correctness: `tests/issue-8096-prepared-promise-any.test.ts` agrees with node on AggregateError (chain, message,
  `errors` and its descriptor, a missing iterable, ToString before IterableToList), Promise.any (first fulfilment,
  rejections in order, empty list, another constructor's capability, the element functions acting once) and
  `finally` (no arguments to `onFinally`, value and reason passed through, a throw or rejection overriding, a
  non-callable `onFinally`, a thenable receiver, a non-object receiver). #8091, #8071, #8040 and #3518 tests pass.
- No ES5 pass lost (1,200-file sample `/home/user/lanes/s5.txt` against `/home/user/lanes/s5-main.fixed.jsonl`).
- Code quality: no copy of the combinator (one `HANDLERS` row); AggregateError is a row of the Error family's own
  list, not a second family; `finally`'s two closures are one parameterised algorithm; size budgets without grants
  but the catalog's (+9 lines in the Error family's row builder, granted above).

## Result

Landed as planned. Measured 2026-12-16, census `--harness real --jobs 2 --timeout-s 240`, base 0b7b2e0b (#8091's
branch head), three files that the loaded box killed ("child exited") re-run alone (all pass):

| Set | Base pass | Branch pass | pass→not-pass |
| --- | --- | --- | --- |
| `built-ins/Promise/any/**`, 94 files | 1 | 44 | 0 |
| `built-ins/Promise/prototype/finally/**`, 31 files | 6 | 20 | 0 |
| `built-ins/AggregateError/**`, 25 files | 0 | 15 | 0 |
| `built-ins/Promise/Symbol.species/**`, 5 files | 0 | 0 | 0 |
| `built-ins/Promise/**`, 729 files | 353 | 409 | 0 |
| ES5 guard, 1,200 files (`s5.txt` vs `s5-main.fixed.jsonl`, main a68dffe5) | 978 | 988 | 0 |

Tests: `tests/issue-8096-prepared-promise-any.test.ts` (new); `tests/issue-8040-prepared-promise.test.ts` names
`Promise.try` as the static still refused and drops the `finally` abort;
`tests/issue-3518-native-realm-requirements.test.ts` lists the new native rows.

What still blocks these directories (branch buckets): the ordinary descriptor plan for user iterators with
a computed `[Symbol.iterator]` key (30, the iterator-protocol lane); `class … extends Promise` /
`extends AggregateError` (12); front-end refusals (closure parameters, `var` initializers: 13); `verifyProperty`'s
`JSON.stringify` and the `%GlobalObject%` / `%Promise%` own keys (8); a primitive iterable (6, the for-of abort);
`isConstructor` of an anonymous built-in (`Reflect.construct of a bound function`, 2);
`AggregateError` with `options.cause` (1).

Follow-ups:

- `%Promise%[@@species]` as a catalog accessor (the 5 `Symbol.species` files and `verifyProperty` of %Promise%'s own
  keys): the catalog models only `@@hasInstance` and `@@toStringTag` symbol keys today.
- InstallErrorCause (`options.cause`) for the whole Error family: one helper beside `errorWithMessage`.

## Adversarial review fixes (2026-12-17)

- AggregateError stays out of the positional Error spread of the realm's intrinsic selectors (`ES5_ERROR_CONSTRUCTORS`)
  and is appended last, so no ES5 selector moves. Prepared output of four ES5 programs (Error family, NativeErrors
  loop, arguments descriptors, strict callee) is byte-identical to main b27c8a29 (sha256); before the fix the first
  two differed.
- `settleWhenDone` takes one `done` arm of the values; the element function's descriptor says `aggregate`, so it no
  longer takes the combinator's name.
- `emptyArray` / `createDataElement` (`dynamic-array-like.ts`) replace the copies in AggregateError's IterableToList
  and the combinators.
- Re-measured on the merge with main b27c8a29: `built-ins/Promise/**` (729 files) 411 pass (409 before the fixes,
  353 on base), 0 pass→not-pass against either.
