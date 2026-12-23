---
id: 8401
title: "Prepared IR path: `yield*` in async generators and `for await` over the async iteration protocol (§7.4.4, §14.7.5, §15.5.5, §27.1.5)"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: async-iteration
goal: ir-full-coverage
sprint: current
depends_on: [8386, 8412]
related: [8109, 8139, 8333, 8386, 8412]
loc-budget-allow:
  # 2026-12-22: the `yield*` and `for await` arms of from-ast.ts call `async/async-iteration.ts`; the visitor's own
  # dispatch and refusal stay beside the sync ones.
  - src/ir/from-ast.ts
---

# #8401 — async iteration on the Prepared path

## Problem

`yield*` in an async generator and `for await` are refused by name (#8386, #8333). Measured 2026-12-22 on #8386's
`6f793c94c2` with the fixed 300-file sample of the ES2018 async-iteration cluster: 131 pass; of the 169 others 76
contain a `yield*` and 71 a `for await` (by source text), 22 stop at something else.

## Implementation Plan

Written before the code. The sync protocol cannot be reused as it is: the async one awaits every inner result and a
`yield*` passes on the inner *value*, not the result object.

**1. One iteration record, one more family.** `IR_DYN_ASYNC_ITERATOR_OPEN(iterable)` is GetIterator(async) (§7.4.4):
GetMethod @@asyncIterator; a present method's iterator is the new family `async` of the iteration slots
(`dynamic-iterator-record.ts`), an absent one falls to the sync GetIterator of `IR_DYN_ITERATOR_OPEN` with its families
unchanged.

**2. No %AsyncFromSyncIteratorPrototype% object.** No program can reach that object, so the frame runs its steps
(§27.1.5) itself and keeps the jobs: a sync step, `await` of its value, then one more `await` that stands for the
promise of the result object. A throwing sync step costs one job, a rejected value two, and between those two the sync
iterator of an unfinished result is closed (AsyncFromSyncIteratorContinuation).

**3. `yield*`.** The step calls `next`, `throw` or `return` by the resume mode, awaits the answer, checks it is an
Object, reads `done` and yields `value` without a further await. The yield has the delegation's slots but no
`delegated` mark: the driver reads `generator-done`, which any other completion code would turn into "done". Without a
`return` the received value is awaited and returned; without a `throw` the iterator is closed (AsyncIteratorClose),
then the TypeError is thrown.

**4. `for await`.** The loop and its head are for-of's (`iterateDynamic`'s try shape); only the step and the close
differ. AsyncIteratorClose awaits the answer of `return` only where there is such a method; of a throw completion the
original error wins.

**Modules.** The frame's sequence in `src/ir/async/async-iteration.ts`, a sibling of `dynamic/dynamic-iteration.ts`;
the loop of a `yield*` is one function (`delegate`) for both. The helper expansions stand beside the sync ones. The refusals in
`lowerForOfStatement`, `lowerAsyncYield` and `memberRefusal` go.

**Not shared: the try around a loop.** The sync one closes in its catch and again in its finally, and its record knows
whether something is left to close. An async close suspends, so each copy of it would be more frame states; the async loop
closes only in its finally and keeps in the frame whether a step is open and whether the body threw.

**Code-quality acceptance.** One for-of head and body lowering for sync and async, one open/step/close per family, no
new runtime body, no new module above 300 lines.

**Acceptance.** `tests/issue-8401.test.ts` prints as node in job order: sync and async iterables in `for await` and
`yield*`; `break`, `return` and a throw out of the body with and without `return`; `next`, `throw` and `return` through a
delegation, with missing methods and non-object answers; rejected values of a sync iterator. Programs without either
construct keep their bytes; no lost pass on the 330-file guard.

## Result

Measured 2026-12-22 with `prepared-census.mts --harness real` on frozen trees, base `f6e501ae14` (#8386):

- the fixed 300-file sample of the cluster goes from 131 to 225 passes, 0 lost (head: this change on #8412 at
  `9c11043a22`);
- the guard of 330 related passing files keeps 330, there and again on #8412's final `750c471afe`.

The whole cluster (3,396 files) was not run for this step. 14 fixed programs and 4 async ones without either construct keep
their bytes.

The 75 sample files that still fail, by cause:

| files | cause |
|---|---|
| 41 | async function declarations as values (#8330, 40 of them `for await` files) |
| 10 | object rest in a pattern |
| 6 | array literals with a spread |
| 5 | an abort without a named detail in a harness call |
| 4 | the `arguments` object |
| 3 | object literals with a spread |
| 6 | one each: `class extends Promise`, a computed `__proto__`, `eval`, an assignment to a `const` of a pattern, an iterated string, an undeclared name |

**Limits.** A string that only a parameter holds aborts as an iterable, as in a sync `for (… of …)`. `for await` in a function
without a frame (#8330) is refused by name.

**A pattern whose initializer is an `await`.** `var [a] = await z` was an abort by name: the operand's type was not taken for
the pattern's. `destructuredValue` (`src/ir/dynamic/source-dynamic-contracts.ts`) now looks through the `await`, because the
head of a `for await` needs it. Such a program outside this feature therefore changes too.

**Where V8 departs from the specification.** This path follows the text of ECMA-262 (section numbers of the 2026-12-22
draft), so node prints other lines here. Rows marked "test" are pinned in `tests/issue-8401.test.ts`.

| case, over a sync iterator unless named | specification | V8 | |
|---|---|---|---|
| `next` throws | rejects, no close (§27.1.5.2.1) | calls `return` first | test |
| `next` answers a non-object | rejects, no close (§27.1.5.2.1) | calls `return` first | test |
| `done` or `value` getter throws after `next` | rejects, no close (§27.1.5.4) | calls `return` first | test |
| `done` or `value` getter throws after `throw` | rejects, no close (§27.1.5.4) | calls `return` first | |
| `throw` throws or is not callable | rejects, no close (§27.1.5.2.3) | calls `return` first | |
| `return` getter throws | rejects (§27.1.5.2.2) | rejects one job earlier | |
| `return(rejected promise)` at a `yield*`, any iterator | goes on as a `throw` (§27.9.3.7) | calls `next` with the reason | test |
