---
id: 8846
title: "Prepared: Atomics.waitAsync, its waiters and timeouts, and Atomics.pause (ES2024, ES2027)"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: atomics
es_edition: ES2024
goal: ir-full-coverage
depends_on: [8540, 8071]
related: [674, 8154, 8365, 8653, 8692]
assignee: "ttraenkler/atomics-wait"
---

# #8846 — Atomics.waitAsync on the Prepared path

## Problem

#8540 brought twelve Atomics functions; `waitAsync` (ES2024) and `pause` (ES2027) stayed keys the realm does not model.
Census on main 6e143a4f4e (2026-12-23, `prepared-census.mts`, real harness, standalone): of the 91 files of
`waitAsync`, `wait`, `notify` and `pause` that use neither BigInt64Array nor `$262.agent.start`, 48 pass. The first
stop of the other 43:

| Files | Blocker |
| --- | --- |
| 31 `waitAsync`, 5 `pause` | the function is absent |
| 5 | a growable SharedArrayBuffer (3), a resizable ArrayBuffer (2) |
| 1 | `immutable-arraybuffer`, a proposal |
| 1 (`wait/cannot-suspend-throws.js`) | written for a host whose agent cannot block (`CanBlockIsFalse`); this one can |

"a dynamic value flows into SharedArrayBuffer without a conversion" is the first stop of the `bigint/` files alone:
without BigInt64Array (#8653, PR 8690) its `BYTES_PER_ELEMENT` has no known type. `atomicsHelper.js` compiles without it.

## What one agent can answer

| Question | Answer |
| --- | --- |
| argument checks, "not-equal", a timeout of 0 or less | as specified |
| `waitAsync` on an equal value | `{ async: true, value }`, whose promise is a waiter of this agent |
| `notify` | wakes this agent's waiters at the buffer and byte position, in order, up to the count; their number is the answer |
| a finite timeout of `waitAsync` | "timed-out" once no job is left, by deadline |
| `waitAsync` without a timeout that nothing notifies | the promise stays pending |
| `wait` on an equal value without a timeout | the run-time abort, by name: it would never end |
| `$262.agent.start` | not answered. A Wasm module starts no thread, its GC arrays cannot be shared with one, and the runner's `$262` has no `agent`: the file throws a TypeError at its first use |

### Time without a timer

The standalone path has a job queue, drained once at the end of the initializer (`drainJobs`), and no timer; its clock
stands still (#8154). `HostEnqueueTimeoutJob` asks only that the job runs after at least the timeout and with no code
running. So time passes where the agent has nothing to do: when the queue is empty, it moves to the earliest deadline.
Every order a program can see is one a host with a real clock can show, and a program that ends does not idle for the
timeout. `Date.now()` shows none of it, as with `Atomics.wait` since #8540.

## Implementation Plan

| Module | Change |
| --- | --- |
| `dynamic-agent-waiters.ts` (new, beside `dynamic-promise-jobs.ts`) | the waiter list: add, notify, time out; the drain with timeouts around `drainJobs` |
| `dynamic-atomics.ts` | `wait` becomes DoWait with a mode, `blocking` or `promised`; `notify` reads its count and wakes; `pause`, which takes no parameter, is `undefined` |
| `dynamic-error-constructors.ts` | takes `nullConst` of `dynamic-value-types.ts`, as the waiter list does |
| `atomics-methods.ts` | the two rows; the list of unmodelled keys goes |
| `source-plain-objects.ts` | a program that spells `waitAsync` holds the Promise family |
| `js.object.agent-waiters` | one contract, the root of the list: a global of `native-realm-promises.ts`, reserved where used |

The list is made of the records the promise machinery has (argument vectors, `js.object.promise-record-set`), so the
root is the only new runtime body.

### Acceptance criteria

- Correctness: every file above whose blocker is the absent function passes, or its other blocker is named here. No
  pass is lost in `built-ins/Atomics`, `built-ins/SharedArrayBuffer` and a sample of 170 ES5 and ES2015 files.
- Agreement with node: `tests/issue-8846-prepared-atomics-wait-async.test.ts`. Two differences are the
  specification's: NotifyWaiter resolves the promise inside `notify`, node does so in a later task, after the queued
  jobs; and `Atomics.pause ( )` ignores its arguments, node 25 throws for a count that is no integral Number.
- Quality: `wait` and `waitAsync` share one DoWait; notify and timeout share one removal; a program without Atomics
  compiles to the same bytes, but for the numbers of the realm selectors after Atomics' own, which move by two.

## Result

Census of 2026-12-23, base main 6e143a4f4e against this branch, standalone, real harness, one job. No pass was lost.

| Files | Run | Pass on main | Pass here |
| --- | --- | --- | --- |
| `Atomics/waitAsync` | 32 | 0 | 29 |
| `Atomics/pause` | 5 | 0 | 5 |
| `Atomics/wait` | 25 | 23 | 23 |
| `Atomics/notify` | 29 | 25 | 25 |
| the other `Atomics` files | 154 | 117 | 117 |
| `SharedArrayBuffer` | 104 | 57 | 57 |
| random ES5 and ES2015 sample | 170 | 149 | 149 |

The same 519 files on the merge with main 120c43a825 (2026-12-23), which brought the neutral object operations
(#8417): no pass lost, and the same counts but for two more in the sample (151), which are not this branch's work. On main 645a718e00 the first four rows and
the sample ran once more, with the same answers. The
waiters, `notify`, a timeout and `pause` also end alike in linear memory (`tests/helpers/backend-parity.ts`, five probes).

The run leaves out the `bigint/` files of the first four rows (77) and the files with `$262.agent.start`. What stays
open in the first four rows, without those:

| Files | Reason |
| --- | --- |
| 5 `retrieve-length-before-index-coercion*` | 2 resizable ArrayBuffers, which pass on a scratch merge with PR 8694; 3 growable SharedArrayBuffers, which that PR does not bring |
| `waitAsync/true-for-timeout.js`, `waitAsync/returns-result-object-value-is-promise-resolves-to-timed-out.js` | `$262.agent` for its clock and `setTimeout`, which the runner's `$262` lacks |
| `wait/cannot-suspend-throws.js` | `CanBlockIsFalse` |
| `notify/immutable-buffer-returns-0.js` | `immutable-arraybuffer` |

109 files start a second agent (`waitAsync` 50, `wait` 43, `notify` 16; 42 of them under `bigint/`): the 67 others all
throw on main, at the first use of `$262.agent`; 12 of them, run here again, still do.

### Next slices

- BigInt elements in Atomics (#8653 is on main): of the 35 `bigint/` files of the first four rows without a second
  agent 5 pass, 29 end at the run-time abort `Atomics.<name> of a BigInt element`, and `waitAsync/bigint/true-for-timeout.js`
  needs the agent's clock. The other functions have 28 `bigint/` files. It takes: `BigInt64Array` as a second waitable
  element; the operand through `elementConversion`; the arithmetic of the BigInt operators and the 64-bit comparison of
  `BigInt.asUintN` beside the Number ones in `readModifyWrite` and `compareExchange`; ToBigInt as `store`'s answer. The
  waiter list needs no change: it keys on byte positions.
- Growable SharedArrayBuffers: 43 `SharedArrayBuffer` files (counted 2026-12-23) and the 3 above. Resizable ArrayBuffers
  (#8692) are on main.
- `Reflect.construct(SharedArrayBuffer, …)` with another new.target: 4 files.

## Review

A fresh reader's findings of 2026-12-23 on head 792c083710, and the answers:

| Finding | Answer |
| --- | --- |
| `pause` threw for a count that is no integral Number. The specification's `Atomics.pause ( )` (tc39/ecma262 main, `sec-atomics.pause`, read 2026-12-23) has no parameter and returns `undefined` | fixed: `pause` is the undefined intrinsic; two tests replace the old one: `undefined` for 1.5, `"1"`, `{}`, `Infinity` and five more, and agreement with node on the rest. The split of `dynamic-number-predicates.ts`, made for `pause` alone, is taken back: the file is main's |
| `noWaiter` repeated `noMessage` of `dynamic-error-constructors.ts` | fixed: both use `nullConst` of `dynamic-value-types.ts`, the shared helper main brought meanwhile |
| `dynamic-promise-statics.ts` exported a second, different `numberOf` | fixed: it is `numberElement` |
| `notifyWaiters` never used the time that `agentHead` always read | fixed: `readNow` reads it where it is used; the end of a timeout reads it only if a waiter expires |

The null carrier is still written out in ten other places, left for a clean-up of their own: `regexp-global-match.ts`,
`dynamic-function-methods.ts`, `dynamic-string-split.ts`, `dynamic-async-generator-queue.ts`, `dynamic-promise-statics.ts`
(`tryCall`), `dynamic-realm-calls.ts`, `dynamic-function-operations.ts`, `dynamic-raw-json.ts`,
`dynamic-value-legalization.ts` and `builtin-method-algorithms.ts`.

After the fixes, on the merge with main 5bbb7fae62 (2026-12-23): `waitAsync` 29 of 32, `pause` 5 of 5 and `notify` 25 of
29 pass, as before.

On the merge with main 8b8384963d (2026-12-24), which brought BigInt64Array (#8653) and resizable buffers (#8692), the
261 files of the first four rows and the sample ran once more, with the 35 `bigint/` files: `waitAsync` 29 of 32, `pause`
5 of 5, `wait` 23 of 25, `notify` 27 of 29 (its two resizable ArrayBuffers pass now), `bigint/` 5 of 35, the sample 153
of 170. No pass was lost.
On the merge with main bf295e748b (2026-12-24), `%Atomics%` joins the complete rows (`COMPLETE_ROW_IDS`), as the Node
compatibility lane asked: `Reflect.ownKeys(Atomics)` aborted while the row lacked `pause` and `waitAsync`.
