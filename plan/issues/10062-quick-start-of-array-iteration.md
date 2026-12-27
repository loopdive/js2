---
id: 10062
title: "Starting a `for…of` over an array searches two properties and compares two functions"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: for-of, spread, array patterns
goal: performance
related: [9598, 9968, 9991]
---

# #10062 — The start of an iteration over an array

## Problem

A program that spells `Symbol.iterator` or uses a `Map` iterates by the protocol. GetIterator of an array then reads
`@@iterator` off `Array.prototype`, compares it with the realm's `values`, reads `next` off the prototype of the array
iterators and compares that too, all to learn that the loop walks indices. The walk over the syntax tree of Acorn's own
text starts 170,000 such loops, about 50 ns each: half of its time (profile, V8 of Node 25.9, main 94e41e066,
2026-12-27).

#9598 leaves the test out where the source proves that nobody replaces an array's iterator. Acorn gives its parser an
iterator of its own and stores under computed keys, so there the answer is only known at run time.

## Implementation Plan

- A realm operation `js.object.iterates-by-indices(value)`, in `native-realm-join-stack.ts`' shape:
  `native-realm-array-iteration.ts` reserves two globals and holds the row, `array-iteration-body.ts` the neutral body,
  so WasmGC and linear memory get the same.
- It answers 1 for an array of the realm that inherits from `Array.prototype`, whose own table holds only `length`, while
  both properties still hold the realm's functions. The globals keep the entries of the two properties once found: a
  write changes an entry in place and a delete marks it, so nothing has to be invalidated.
- 0 says nothing: the specified steps run as before.
- One place asks, `openRecord` (`dynamic-iterator-record.ts`), so `for…of`, array patterns, spreads and the built-ins that
  consume an iterable all profit. Its two ways to run the specified steps become the arms of one expression.
- A program that makes further realms keeps the specified steps: the copies of a realm's functions would share the
  entries.

Acceptance: same answers as Node on both backends where a program assigns, defines, deletes or restores the iterator or
`next`, for own iterators, other prototypes and subclasses; code quality: no second search, no copy of an existing test.

## Result

Acorn's bundled page program, warm median of 50 rounds in alternating processes, Node 25.9, 2026-12-27, before (main
94e41e066) and after (main f044b0e13 with this change):

| ms | before | after |
| --- | --- | --- |
| walk over the tree | 33 | 23 |
| parse | 27 | 27 |

Not changed: a `return` that a program puts on the prototype of the array iterators is still the named run-time stop.

A program that iterates an array, then deletes one of the two properties and defines it again, keeps the general steps from
then on: the kept entry stays the deleted one. It is as fast as before this change.

An independent review ran twelve further programs on both backends against Node (500 to 2,000 keys added to and deleted
from `Array.prototype`, proxies as prototypes, `yield*`, 400,000 allocating passes in linear memory, setup run at build
time) and found no wrong answer. Its findings about structure are fixed.
