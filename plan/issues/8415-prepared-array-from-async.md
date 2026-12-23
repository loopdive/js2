---
id: 8415
title: "Prepared IR path: `Array.fromAsync` (§23.1.2.1, ES2026)"
status: done
completed: 2026-12-23
assignee: ttraenkler/session-e
created: 2026-12-22
updated: 2026-12-23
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
| 8 | a class in a block | PR 8421 |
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

## Result

`TEST262_COMPILER_PATH=ir`, standalone, honest oracle, the compiler bundle built from each tree:

| Tree | `Array/fromAsync` (95) | `Array/from` (47) | `Array/of` (16) |
| --- | ---: | ---: | ---: |
| base `465d6f18e6`, 2026-12-22 | 0 | | |
| this change alone, `e80128c0c5`, 2026-12-22 | 44 | | |
| before: PR 8703, `fcdff38dff`, 2026-12-23 | 0 | 45 | 14 |
| this change merged with it, `d9de93b0cc`, 2026-12-23 | 77 | 45 | 14 |
| **after: with the two fixes of the review of that merge, on `7daa17c690`, 2026-12-23** | **79** | 45 | 14 |

What stops the other 16 (where they stop; the causes were not looked into):

| Files | Stop |
| ---: | --- |
| 6 | a nested async function does not find or cannot capture a name of the function around it: `async-iterable-input`, `async-iterable-input-does-not-await-input`, `sync-iterable-with-rejecting-thenable-closes`, `this-constructor`, `this-constructor-operations`, `returns-promise` |
| 6 | run-time abort on a value kind the program does not hold: `asyncitems-arraybuffer`, `-bigint`, `-symbol`, `-arraylike-length-accessor-throws`, `-arraylike-promise`, `thisarg-primitive-sloppy` |
| 2 | an awaited value flows into a variable of type any: `this-constructor-with-readonly-elements`, `this-non-constructor` |
| 1 | run-time abort in a property read: `mapfn-result-awaited-once-per-iteration` |
| 1 | ToPrimitive of an object in a program that names `Symbol`: `asyncitems-uses-intrinsic-iterator-symbols` |

**Neighbouring files:** 372 files (`Array.from` and `Array.of` in full; samples of `Promise`, `for await` and the async
iterator prototypes), `e80128c0c5` against `1329db0857`, 2026-12-22: 295 pass on both sides, none lost, none gained.

**Review** (session lead, on `e80128c0c5`): 18 further programs compared with node 24.22.3, 15 agree. The three others are not
caused by this change: a built-in read by a computed name (`Array["from" + "Async"]`, also `Array["fr" + "om"]`) aborts at run
time; an async arrow whose frame would hold a string is refused (#8595); an async iterable whose `next` returns a promise of
`{ value: Promise, … }` makes the compiler throw before the IR is built.

**Review of the merge** (Session O, on `7daa17c690`): release after two fixes, both in. The merge had lost `var { fromAsync } = Array`,
because the survey of built-ins read as values was asked before it was filled, and a primitive source (`Array.fromAsync(5)`)
aborted; it takes `arrayLikeItems` now, as `Array.from` does.

**Still open, and older than this change:** `Array.from(Symbol())` aborts at run time in a program that reads `Symbol` by a computed name (`Symbol[kind]`), on `fcdff38dff` without this change too, and so does `Array.fromAsync(Symbol())`.

**Bytes:** `scripts/prepared-byte-identity.mts`, 805 programs: no difference, `e80128c0c5` against `1329db0857`, and on the
merge, with and without the two fixes, against `fcdff38dff`.

**Node is no reference where an iterator closes.** V8's `Array.fromAsync` calls `return` after a failed step of the
iterator, which §23.1.2.1 does not, so it settles one job later (node 22.23.5 and 24.22.3), and it does not settle where
that `return` fails. V8's own `for await` agrees with this implementation. One test pins those lines.

**Found by the merge:** the list of members the realm does not implement (#8547, `realm-unlisted-members.ts`) also named
`Array.fromAsync`, so the realm would have held two rows for it. The entry is gone; the row test of #3518 notices such a pair.
