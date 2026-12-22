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

## Result, 2026-12-22

Official runner (`TEST262_COMPILER_PATH=ir`, standalone, honest oracle) on the 32 files of `built-ins/Iterator/concat`:
1 → @PASS@ pass, base `01d23274e3` and this branch both run here. @PROP@

What stops the other 10:

| Files | Stop | Owner |
|---|---|---|
| `iterable-primitive-wrapper-objects`, `throws-typeerror-when-{iterable-not-an-object,iterator-method-not-callable,iterator-not-an-object}` | a BigInt literal | unknown |
| `get-iterator-method-only-once` | an array literal with a spread element | unknown |
| `many-arguments` | a call through a value with a spread argument | unknown |
| `next-method-called-with-zero-arguments`, `return-method-called-with-zero-arguments` | `arguments.length` outside the function's entry | unknown |
| `inner-iterator-created-in-order` | "a dynamic value flows into any without a conversion (BinaryExpression)" | unknown |
| `next-method-returns-throwing-value-done` | `class … extends Error` | #8167 |

Related files: @LAZY@

Node 22 has no `Iterator.concat`; the test programs' logs are what JavaScriptCore (bun 1.4.4) prints for them.

**Size** (optimizer off). A program that holds %Iterator% carries the new method's row: +47 to +55 bytes for a `for-of` over
a generator, a Map or `Array.from`; a `for-of` over an array alone is byte-identical. So "programs without a helper keep
their bytes" holds only for programs without %Iterator%. A program with a lazy helper grows by 0.9 to 1.8 KB (`map` 116,809 →
117,756). In a program that holds iterators, `x.concat(…)` on a receiver whose type is not known may be Iterator.concat
and brings the lazy iterators in: 84,598 → 107,664 bytes. `x.map(…)` has had the same rule since #8371; an array's or a
String's `concat` does not.

**As before:** Object.prototype.toString of a helper object is the named abort in a program that holds a symbol as a value
(`{ [Symbol.iterator]: … }`), for `map`'s object on the base too (#8358).

## Found on the way

`eval("var ev = null || 'ev'"); print(ev); print(String(new Function("a", "return a || 'fn'")(null)));` (sloppy script,
strict Prepared path, standalone): the compiler throws "startup source … has an invalid Script property binding" instead of
refusing. Same on main `999d893268`. The `eval` half alone compiles and answers right. Not part of this issue.
