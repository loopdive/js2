---
id: 8415
title: "Prepared IR path: `Array.fromAsync` (§23.1.2.1, ES2026)"
status: in-progress
assignee: ttraenkler/session-e
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: array-from-async
goal: ir-full-coverage
sprint: current
depends_on: [8330, 8401, 8414]
related: [8083, 8333, 8386, 8348]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-23: +12 lines over the merged main, all of #8330: the coroutine predicate of an async declaration and its
  # hand-over to `lowerGeneratorClosureStart`; the walk itself stays in `generator-closures.ts`.
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-23: +3 lines: the row and the selector of Array.fromAsync, in the tables that list each built-in.
---

# #8415 — `Array.fromAsync` on the Prepared path

## Problem

The realm has no `Array.fromAsync`. Measured 2026-12-22 on `465d6f18e6` (#8414 with #8330 merged in), all 95 files of
`test/built-ins/Array/fromAsync`: 0 pass. First stop of each file:

| Files | Stop | Owner |
| ---: | --- | --- |
| 48 | `Array.fromAsync` is not reachable | this issue |
| 13 | an async function's frame holds a captured cell | #8348 (PR 8418) |
| 8 | a class in a block | #8421 (PR 8472) |
| 7 | a BigInt literal | PR 8397 |
| 6 | an async generator declaration | #8386 with #8330 |
| 5 | `coerce.to_externref` of an externref value in an async function | #8492 |
| 4 | a generator declared in an async function | #8491 |
| 4 | one each: a TDZ read, ToPrimitive with a Symbol, a store on a closure's element, a captured non-local | open |

## Implementation Plan

Written before the code.

**1. The algorithm is a coroutine, not a state machine by hand.** Every step of the closure `fromAsync` runs is a step
of an async function (§27.7.5), and the program already has the frame that awaits (#8333) and the async iteration that
runs in it (#8401). So its body is one derived generator function, `__array_from_async(C, items, mapfn, thisArg)`,
written with the front end's builder in `src/ir/async/array-from-async.ts`. The realm's `Array.fromAsync` starts it as
`IR_DYN_ASYNC_START` starts an async function's body and answers that promise.

**2. One function per program, where a site needs it.** The built-in's algorithm calls the helper symbol
`IR_DYN_ARRAY_FROM_ASYNC`. The pass that lifts the shared conversions (`shared-functions.ts`) already gives such a
symbol one derived function on its first call and legalizes it; it learns to take a body besides the one-call helpers.
A program without a site has no function, so it stays byte-identical.

**3. Reuse.** `iterateAsync` splits into its opening and its steps, so that a caller can ask in between whether the
value iterates at all: `IR_DYN_ASYNC_ITERATOR_OR_ARRAY_LIKE` is the open whose missing `@@iterator` is an array-like
instead of the TypeError. `created`, `defineAt`, the test of `mapfn`, LengthOfArrayLike and Set `length` are those of
`Array.from` (`dynamic-array-from.ts`), which the frame reaches by helper calls (`dynamic-array-from-async.ts`).

**4. Order of the steps** (§23.1.2.1 step 3): the test of `mapfn`; GetMethod `@@asyncIterator`, then `@@iterator`, and the
iterator; Construct(C), whose throw does not close; per value: map, await the mapped value, define — a throw of these
closes the iterator and awaits its `return`; Set `length` at the end, whose throw does not close. An array-like: its
length, Construct(C, length), and per index Get, await, map, await, define.

**5. The realm.** A row `fromAsync` (length 1) beside `from`, `isArray` and `of`; its selector goes to the end of the
list, so that no other built-in's number moves. A program that names it holds the array, generator, promise and async
function families, as one with an async function does.

**Quality criterion:** no second copy of the iteration protocol, of Await, or of an `Array.from` step; no new
hand-written state machine.

**Correctness criteria:** the test file prints as node does, job order included; the 95 files gain, no neighbour is
lost; programs without `Array.fromAsync` are byte-identical.
