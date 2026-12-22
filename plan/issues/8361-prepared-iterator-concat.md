---
id: 8361
title: "Prepared IR path: Iterator.concat"
status: in-progress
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
