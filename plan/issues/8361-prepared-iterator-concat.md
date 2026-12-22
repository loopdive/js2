---
id: 8361
title: "Prepared IR path: Iterator.concat"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-built-ins
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8371, 8397]
related: [8358, 8371, 8397, 8360]
# 2026-12-22: one appended row of the selector list, with its comment. The list is one table and cannot be split.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8361 — Iterator.concat

## Problem

%Iterator% (#8358, #8397) has `from` but not `concat` (ES2026, §27.1.3.2.1), so a read of it is `undefined`.

Measured 2026-12-22 on #8397's head `01d23274e3`, official runner (`TEST262_COMPILER_PATH=ir`, standalone, honest
oracle), all 32 files of `built-ins/Iterator/concat`: **1 pass**, 23 fail, 8 compile errors.

| Files | What stops them |
|---|---|
| 21 | `Iterator.concat` is missing |
| 4 | a BigInt literal (2 compile errors, 2 run-time aborts of the function holding it) |
| 2 | a spread array literal or a spread argument |
| 2 | `arguments.length` outside the function's entry |
| 1 | `class … extends Error` (#8167) |
| 1 | `+` of a dynamic value whose result is typed |

So 21 files need this issue alone (`is-function.js` among them), 10 need another feature too, 1 passes already.

## Implementation Plan

`concat` is a lazy helper without an underlying iterator: a helper object (%IteratorHelperPrototype%) whose `next` runs
an inner iterator until it is done and then opens the next one. flatMap's object already does the first half.

1. **Contract** (`iterator-members.ts`): `concat` joins `ITERATOR_STATICS`; a helper object's kind is an index of
   `HELPER_OBJECT_KINDS`, the lazy helpers and `concat`. Its selector is appended to `NATIVE_INTRINSIC_SELECTORS`.
2. **The object** (`dynamic-lazy-iterators.ts`): the same state vector « iterator, next, callback, inner », where `concat`
   has no iterator and its list of iterables stands for the callback; the count is the position in that list. `next`
   keeps its one loop: flatMap's step over the inner record serves both, and where that is over, `concat` opens the next
   iterable instead of pulling the underlying iterator. `return` closes the inner iterator, then the underlying one where
   there is one.
3. **The list** (`dynamic-iterator-concat.ts`, new): the arguments' check at the call (an Object with a callable
   @@iterator, in order) into a realm array « method, iterable, … », and the step that opens the next.
4. **GetMethod(@@iterator) apart from its call** (`dynamic-for-of.ts`): `iteratorMethodOf` reads the method and iterates at
   once; `concat` reads it at the call and calls it in `next`. The read becomes `iteratorMethod`, which `iteratorMethodOf`
   uses; `dynamic-iterator-from.ts` shares the dispatch on the kind of an iterable and the record of what is opened.

**Reuse / no duplicate:** no second helper object, `next`, `return`, re-entrancy check, @@iterator lookup or protocol.

**Acceptance.** Correctness: the 21 files pass; the list's order, laziness, closing and re-entrancy agree with a model of
the specification; no pass lost under `built-ins/Iterator` or on related iteration files; programs without a helper keep
their bytes. Quality: one new module with one concern; no arm of `next` is written twice.

## Result, 2026-12-22

Official runner (`TEST262_COMPILER_PATH=ir`, standalone, honest oracle) on the 32 files of `built-ins/Iterator/concat`:
1 pass on `01d23274e3`, **21 pass** here (merged with `03e9a4c00d`). The plan expected one more, `prop-desc`.

What stops the other 11:

| Files | Stop | Owner |
|---|---|---|
| `iterable-primitive-wrapper-objects`, `throws-typeerror-when-{iterable-not-an-object,iterator-method-not-callable,iterator-not-an-object}` | a BigInt literal | PR 8397 |
| `get-iterator-method-only-once` | an array literal with a spread element | PR 8384, not checked |
| `many-arguments` | a call through a value with a spread argument | PR 8384 |
| `next-method-called-with-zero-arguments`, `return-method-called-with-zero-arguments` | `arguments.length` outside the function's entry | none known |
| `inner-iterator-created-in-order` | "a dynamic value flows into any without a conversion (BinaryExpression)" | none known |
| `next-method-returns-throwing-value-done` | `class … extends Error` | PR 8477; with it the file ends at a run-time abort in `js.object.get`, reported by its author on a merge without this branch |
| `prop-desc` | the runner's own stand-in for the global `Iterator` (`scripts/test262-iterator-binding.mjs`) copies the statics by assignment, so they are enumerable. `verifyProperty` on the realm's %Iterator% passes. `from/prop-desc` fails for the same reason | a global `Iterator` on the Prepared path |

Related files, same runner: all 203 of `Iterator/from` and `Iterator/prototype/{map,filter,take,drop,flatMap}`. 160 pass
here. The other 43 were run on `03e9a4c00d` too and have the same status there, so none is lost. The rest of
`built-ins/Iterator` and other iteration files were not run.

Node 22 has no `Iterator.concat`; the test programs' logs are what JavaScriptCore (bun 1.4.4) prints for them.

**Size** (optimizer off; the first and third row on `01d23274e3`, the second on `03e9a4c00d`). "Programs without a helper
keep their bytes" holds only for a program without %Iterator%, such as a `for-of` over an array:

| Program | Growth |
|---|---|
| holds %Iterator% (`for-of` over a generator, a Map; `Array.from`) | 47 to 55 bytes, the method's row |
| holds a generator and calls an array's `concat` | 722 bytes: Iterator.concat as a function object, without its algorithm |
| has a lazy helper (`map` 116,809 → 117,756; `flatMap` 120,499 → 122,227) | 0.9 to 1.8 KB |
| holds iterators and calls `x.concat(…)` on a receiver of unknown type | 23 KB (84,598 → 107,664): it may be Iterator.concat, so the lazy iterators come in, as for `x.map(…)` since #8371 |

**As before:** Object.prototype.toString of a helper object is the named abort in a program that holds a symbol as a value
(`{ [Symbol.iterator]: … }`), for `map`'s object on the base too (#8358).

## Found on the way

`eval("var ev = null || 'ev'"); print(ev); print(String(new Function("a", "return a || 'fn'")(null)));` (sloppy script,
strict Prepared path, standalone): the compiler throws "startup source … has an invalid Script property binding" instead of
refusing. Same on main `999d893268`. The `eval` half alone compiles and answers right. Not part of this issue.
