---
id: 10185
title: "A program that prints an object keeps the proven types of its functions"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: proven-types
goal: performance
related: [7172, 9067, 10137, 10151, 10164]
---

# A program that prints an object keeps the proven types of its functions

## Problem

`console.log({ a: 1 })` brings js2's console library into the program (#7172). The library has no proof that it leaves the
built-ins alone (#10137), so the program loses its own proofs: it looks up `charCodeAt` in each pass, and its functions
have no types (#10151). One such line makes a program several times slower, far away from the line.

Measured on 2026-12-27 (main f4ef8f86d, Node 25.9, 4 cores, `--target wasi -O`), milliseconds:

| Program that ends with `console.log({ … })` | Before | After | Node |
|---|---|---|---|
| 800 sums over a text of 14,000 characters, two functions | 426 | 39 | 68 |
| 20 million additions of small vectors | 198 | 113 | 230 |
| counting words in a `Map` and hashing them | 603 | 373 | 127 |
| grouping records of `JSON.parse` | 457 | 462 | 67 |

## Implementation Plan

What keeps the audit of #9067 from the proof, and where it changes:

- A descriptor's `get` counts as unknown, so reading a Map's size with `Map.prototype`'s getter is a call of anything.
  `BuiltIns.getterOf` answers what such a getter is, and `descriptor` in `objects-and-functions.ts` asks it.
- `RegExp.prototype.toString` counts as storing `lastIndex`; `valueOf` of a BigInt or Symbol has no row.
- `src/stdlib/console/index.ts` defines the methods under a key that no code spells; it names the five now.
- Objects that print themselves (`nodejs.util.inspect.custom`) run a method of the program with values that the library
  got anywhere. That becomes an optional part, `custom-text.ts`. It is only in programs that can have such objects:
  they name `inspect`, make a symbol by a name that they do not spell, or hold Node's library. No proof covers it.
- `new Uint8Array(buffer)` iterates what is no buffer. A `DataView` does not.

The text of the library depends on its parts, so `build-library-facts.mts` proves each choice of them (64, 5 seconds).
In turn, a call of a console method now runs the accessors and methods of everything it gets (`outside.call`), where a
library is in the program.

- Quality: no list of exceptions for the console; the proof is the same as for every other library. The modules of
  `console/ordinary/`, which no compile uses since #8896, go.
- Acceptance: the proof holds for every choice without `custom-text.ts`; programs in which printing changes a variable
  print what Node prints.

## Result

See the table. The modules are smaller, too: 382 instead of 410 KB for the first program.

The last program does not gain: it reads objects that `JSON.parse` made, of which nothing is proven.
