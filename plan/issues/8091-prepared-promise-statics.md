---
id: 8091
title: "Prepared IR path: Promise.resolve, reject, all, allSettled, race over NewPromiseCapability of any constructor (§27.2.1.5, §27.2.4)"
status: done
completed: 2026-12-16
assignee: ttraenkler/claude-ir-promise-statics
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
related: [8071, 8040, 7933, 8083, 7354, 8095]
loc-budget-allow:
  # 2026-12-16 (#8091): the Promise constructor row lists its native statics (`identityOnly`) and NATIVE_MEMBERS
  # names them, beside %Promise.prototype%'s; promiseRows builds the anonymous built-ins from one table. +4 lines in
  # the rows the family already owns; the catalog's private row builders are not exported.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8091 — Promise statics on the Prepared path

## Problem

#8071 left %Promise%'s statics as the identity-only row's compile refusal (`Promise.resolve is not reachable on this
path yet`), and NewPromiseCapability only for %Promise% itself: `then` on a promise whose `constructor` is another
constructor was the run-time abort "a promise capability of a constructor other than %Promise%".

Measured before coding (census `scripts/ir-census/prepared-census.mts --harness real --jobs 2 --timeout-s 240`, main
f3f39486, 2026-12-16), all 729 files of `built-ins/Promise/**`: 115 pass / 94 fail / 520 compile error. The largest
buckets: the compile refusal of `Promise.allSettled` (68), `Promise.all` (59), `Promise.resolve` (59 + 13 from the front
end), `Promise.any` (33), `Promise.reject` (6), and the run-time aborts of the same names (12).

## Implementation Plan

Target structure, each piece beside its siblings:

- **Shared contract** `src/shared/contracts/promise-members.ts`: `NATIVE_PROMISE_STATICS` (`all`, `allSettled`,
  `race`, `reject`, `resolve`) beside `NATIVE_PROMISE_METHODS`; `PROMISE_RESOLVING_FUNCTIONS` becomes
  `PROMISE_ABSTRACT_FUNCTIONS`, one table of the anonymous built-ins with their `length`: the two resolving functions,
  GetCapabilitiesExecutor and the element functions of `all` and `allSettled`.
- **Catalog** (`native-realm-catalog.ts`): the constructor row's `identityOnly` lists the native statics (so the front
  end no longer refuses them), `NATIVE_MEMBERS.Promise` marks them native, `promiseRows` maps the one table.
  Requirements hold the family's anonymous built-ins from the same table.
- **Runtime, the existing promise module** `realm-promise-bodies.ts`: one body, `js.object.promise-record-set(record,
  index, value)`, the element write of an argument-vector record (the capability record GetCapabilitiesExecutor fills,
  [[RemainingElements]]). Rows in `native-realm-promises.ts`, `ordinary-object-callables.ts`, the manifest.
- **IR legalization**, by concern:
  - `dynamic-promise-capability.ts` (new): NewPromiseCapability(C) — %Promise%'s in place (by identity), any other
    constructor through [[Construct]] with an executor function over a `[resolve, reject]` record; the executor's
    [[Call]]; `invokeThen` (Invoke(v, "then", …)), which `catch` already wrote inline and the combinators need;
    `callCapability`. A capability is an argument vector `[promise, resolve, reject]`.
  - `dynamic-promise-statics.ts` (new): `resolve` (PromiseResolve), `reject`, the combinators `all`, `allSettled`,
    `race` (one parameterised algorithm), the element functions' [[Call]].
  - `dynamic-promise.ts`: `then` reads SpeciesConstructor (`constructor`, then @@species) and asks
    `newPromiseCapability`, which replaces the other-constructor abort; `catch` calls `invokeThen`.
  - `dynamic-promise-jobs.ts`: the resolving functions' bound-function creation becomes `promiseFunction(kind, state)`,
    which every anonymous built-in's function is made by.
- **Iteration**: `forEachIterated` in `dynamic-for-of.ts` beside `defaultIteratedArray`: the loop the Map/Set
  constructor wrote inline (`dynamic-collections.ts` `addEntries`), now shared by it and the combinators.
- **Construction**: NewPromiseCapability's Construct(C, « executor ») is `constructOr` (`dynamic-function-operations.ts`,
  #8083's constructor-generic step), with its own TypeError where C is no constructor; a bound C constructs its target.
- **Gating**: the statics' names join %Promise.prototype%'s in `FAMILY_PROTOTYPE_METHODS` (`builtin-prototype-keys.ts`):
  a value read under `all` or `resolve` is a built-in only where the program holds the Promise family. `resolve` is
  `realmCalls` (the combinators call C.resolve through a value).

Reuse: bound functions over records for every anonymous built-in (no new function kind); argument vectors for the
capability, element and counter records (no new list type); `promise-claim` for [[AlreadyCalled]]; the realm array,
`define-data` and `indexKey` for the values list; `attempt` for IfAbruptRejectPromise; the realm's construct path.

Removed duplicates: the inline Invoke in `catch`, the inline array-iteration loop in `addEntries`, the inline bound
function seeding in CreateResolvingFunctions.

Refused by name: an iterable other than a realm array with its default iterator ("for-of over a value whose iterator
the realm does not run"); a built-in constructor other than %Promise% as C, or a bound one whose target is bound or
built-in (`new`'s aborts: "new on a built-in function the realm holds", "new on a bound function whose target is
bound"); `any`, `try`, `withResolvers` stay the identity row's compile refusal.

Acceptance:

- Correctness: `tests/issue-8091-prepared-promise-statics.test.ts` agrees with node on resolve/reject (identity,
  thenables, non-object `this`, another constructor), the combinators' order and values, rejections, a non-iterable
  argument, another constructor's `resolve`, the element functions' shape and once-only call, the executor's
  TypeErrors; `tests/issue-8071-prepared-promise-jobs.test.ts` on `then` through a @@species constructor.
- No ES5 pass lost (1,200-file sample `/home/user/lanes/s5.txt` against `/home/user/lanes/s5-main.fixed.jsonl`).
- Code quality: one module per concern (capability, statics); the three combinators are one parameterised algorithm,
  the element functions one; no new list or function kind; the three inline duplicates above folded into shared
  helpers; programs without Promise compile as before.

## Result

Landed as planned. Measured 2026-12-16, census `--harness real --jobs 2 --timeout-s 240`, base main f3f39486:

| Set | Base | Branch | pass→not-pass |
| --- | --- | --- | --- |
| `built-ins/Promise/**`, 729 files | 115 pass / 94 fail / 520 compile error | 349 pass / 165 fail / 215 compile error | 0 |
| of those, the 399 ES2015 files | 110 pass | 279 pass | 0 |
| `built-ins/Promise/**` after the review fixes and main 9bd67d30 (#8192 merged) | 115 pass | 354 pass | 0 |
| ES5 guard, 1,200 files (`s5.txt` vs `s5-main.fixed.jsonl`) | 978 | 988 | 0 |
| ES5 guard after the review fixes and main 9bd67d30, first 300 files of `s5.txt` | 240 | 242 | 0 |

Tests: `tests/issue-8091-prepared-promise-statics.test.ts` (new); `tests/issue-8071-prepared-promise-jobs.test.ts`
replaces the other-constructor abort with node agreement on `then` through a @@species constructor, and its node
agreement helper moves to `tests/helpers/prepared-print-agreement.ts`, which both use; `tests/issue-8040-prepared-promise.test.ts`
names `Promise.any` as the static still refused; `tests/issue-3518-native-realm-requirements.test.ts` lists the new
native rows (and four native String/Array rows main's list had missed: `endsWith`, `includes`, `startsWith`,
`reverse`).

What still blocks the family (branch buckets): the ordinary descriptor plan (`body-shape-rejected`, 73); `$262` /
global object reads (`%GlobalObject%` unmodelled, 56, mostly the `*Keyed` proposals); iterables that are not realm
arrays (49: user iterators, strings); `any`, `try`, `withResolvers` and the `*Keyed` proposals (compile refusals,
~85); `%Promise%`'s complete own keys with the @@species getter (16, `verifyProperty`); `class … extends Promise` (~25).

Follow-ups:

- SpeciesConstructor (`then`) skips the read of `Promise[@@species]` while the realm's getter is pristine: where the
  `constructor` is %Promise% itself it answers %Promise% without calling the getter. A program that redefines
  `Promise[Symbol.species]` needs that read (with the realm's getter as an ordinary accessor) before this shortcut is
  safe to keep; until then it is correct only while no program can change the getter.
- [#8095](8095-ir-shared-require-callable.md): one shared IsCallable-or-TypeError helper for the ~10 inline copies
  (this PR adds three of them, in the Promise modules).
- Invoke(v, "then") on a primitive other than `undefined` / `null` (a C.resolve returning one) rejects with Call's
  TypeError where the program can obtain no realm object a primitive reads through; where it can (it reads
  `Number.prototype`, holds the Object family, …) it stays the run-time abort `Promise.<name> on a primitive`.
