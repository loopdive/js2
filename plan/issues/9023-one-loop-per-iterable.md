---
id: 9023
title: "IR Prepared: a built-in has one loop over its iterable"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: iterators
goal: ir-full-coverage
sprint: current
related: [8097, 8109, 8909, 8962, 8979, 8983]
---

# #9023 — a built-in has one loop over its iterable

## Problem (measured)

Node 24.24.0's `primordials.js` compiles in 236 s to 7.4 MB on the Prepared path (branch of #8983, cloud machine with 4
cores). 20 functions of about 250 kB each are 5 of the 6.3 MB of code: `Array.from`, the fill of each collection, the
`Promise` combinators, `AggregateError`, `Reflect.construct` and each spread. One of them, `__fill_Set`, holds the step of
an iterator 37 times. GetIterator finds the iterator in one of many branches (the kind of the iterable, where its method
comes from, which default iterator that is), and each branch wrote the consumer's whole loop.

## Implementation Plan

- A for-of of the source already works another way (#8109): each branch leaves the record in slots, and one step per family
  of iterator follows. The built-ins take the same way.
- `dynamic-iterated-values.ts` (new) has what the built-ins share: `overIterable` searches, then writes one loop per family
  that a branch found; `forEachIterated` and `indexedValues` move there.
- Built on #8909, which gave `forEachIterated` one loop per family over `recordSlots`, `writeRecord` and `readRecord`
  (`dynamic-iterator-record.ts`). The same record now serves `Array.from`, the TypedArray constructors and `flatMap`, and
  an async iterator's record is written by `writeRecord` too.
- `dynamic-for-of.ts` only searches: `Iterated` loses its loop argument, and `byProtocol` goes.
- `Array.from` constructs its result between the search and the call of the iterator's method (§23.1.2.1 step 5):
  `IterableConsumer.begin`.

**Correctness:** the order of the observable steps is kept. **Quality:** one mechanism for source loops and built-ins.
**Performance:** no loop is slower. A first version kept the loops and shared a function for the step of an iterator. It
compiled as fast, but `Array.from(generator)` took 11 to 16 % longer on Node 24, because of the call in each step.

## Result

- `primordials.js`: 43 s and 2.4 MB, from 236 s and 7.4 MB (93 s and 3.8 MB with #8909 alone); the same 28 of 29 sample
  checks equal Node.
- 805 programs of `scripts/prepared-byte-identity.mts`: byte-identical to #8909's branch.
- Merged with #9009, whose shared list of an iterable (`dynamic-iterable-list.ts`) now has one loop per family too. Not
  covered: `new TypedArray(iterable)` where the program does not share that list has its loops once per kind of object.
- Loops, time against main: on Node 24.22 between 0.95 and 1.02 (15 loops of built-ins). On Node 22.23
  `Array.from(map.values())` 0.71 and a spread of a generator 0.88.
- Test: `tests/issue-9023-one-loop-per-iterable.test.ts`. The whole Node file found two arms that more than one branch
  writes with the same values (`flatMap`, an array-like for `Array.from`); the test holds both.
