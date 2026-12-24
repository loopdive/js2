---
id: 8979
title: "IR Prepared: one shared function fills a collection from an iterable"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: Map, Set
goal: ir-full-coverage
sprint: current
related: [7933, 8585, 8863]
---

# #8979 — one shared function fills a collection from an iterable

## Problem (measured)

`new Map(x)`, `new Set(x)`, `new WeakMap(x)` and `new WeakSet(x)` write the whole iteration of `x` where they stand: every
kind of iterable and every iterator the program holds. The program's shared construction of an unknown constructor
(`__construct:N`, #8585) holds all four, once per number of arguments. In a program that reads the global constructors by
name, `__construct:1` alone has 202 kB. Node's `primordials.js` is such a program.

## Implementation Plan

- `dynamic-shared-collection-fill.ts` (new) names the family, one function per collection, as
  `dynamic-shared-member-access.ts` (#8863) does for member accesses.
- `dynamic-collections.ts`: `dynamicCollectionConstruction` calls it, and `addEntries` is its body, unchanged. `new`,
  `super(…)`, `Reflect.construct` and a construction through a value all go through that one place.
- The rule of #8863 holds: an iterable of a known kind (an array literal) leaves a loop the site writes.
  It is about 3.8 kB where the shared function is about 8 kB, so one site is smaller without it and several are not.
- `sharesConverting` decides whether the program may hold such functions, as for `__construct:N`.

**Correctness:** the same steps in the same order. **Quality:** no second fill, no new mechanism. **Performance:** filling a
collection at run time costs the same.

## Result

Main e21fcb2a59 against this change, Prepared path, standalone, unoptimised, one machine:

| Program | Bytes before | after | Compile before | after |
|---|--:|--:|--:|--:|
| `Map`, `Set`, `WeakMap` constructed through a value with 1, 2 and 3 arguments | 337,294 | 188,592 | 7.4 s | 4.0 s |
| a subclass of `Map` and a `new Map` | 108,942 | 101,150 | 1.0 s | 0.9 s |
| one `new Set(x)` of an unknown `x` | 86,143 | 86,183 | 0.5 s | 0.6 s |

Run time (median of 15, ms): 200,000 sets of three values 106 before and 104 after; two sets of 200,000 values 16.6 and
16.5 to 18.1; a map of 50,000 entries 2.8 to 3.0 and 2.9 to 4.4 (two runs each; the higher figures did not repeat).
