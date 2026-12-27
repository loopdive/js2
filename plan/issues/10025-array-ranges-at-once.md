---
id: 10025
title: "Copies of an ordinary array go element by element"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: Array.prototype.slice, concat, splice, array spread, spread arguments
goal: performance
related: [8536, 9888, 10000, 10006]
---

# #10025 — `slice`, `concat`, `splice` and spreads copy a dense array at once

## Problem

An ordinary array holds its elements in a sequence (#8536), but its copies asked for each element whether it exists, read
it and defined it on the new array. In `node_modules/.pnpm` of this repository (2026-12-27, 14,892 different files) there are
about 8,000 `.slice(`, 2,300 `.concat(` and 2,300 array literals with a spread, strings among the first two.

## Implementation Plan

- `js.object.try-append-range(target, at, source, from, to)` (`dense-array-append-range.ts`), new: the range of one dense array
  goes behind the last element of another in one copy. Both are dense and the source has an element at each index of the
  range, so the specified steps would run no code either. It answers false before any change for everything else: holes,
  getters, proxies, a species that answers an array with elements, a frozen one.
- The specified steps ask for it once in each of the three places they all come from: `copyElements` (slice, splice, concat,
  one loop instead of two), the spread of a literal and `listOf`, the list a built-in makes of an iterable. The latter two
  give the walk over an array's indices (`indexedValues`) what to do with all of them (`AtOnce`).
- `setLength` does nothing for a dense array that has the length already.
- `unlessDoneByRealm` moves from the object copies (#10006) to `dynamic-array-like.ts`, as both use it.
- The body is neutral, so WasmGC and linear memory get the same change.

Acceptance: the same answers as Node on both backends, also for species, holes, getters, changed iterators and inherited
elements; appending many ranges in turn stays linear; no second copy of a loop.

## Test Results

µs per call, an array of 16 numbers, best of 15 runs of 1,000 calls after 20,000 calls, Node 22, one container, 2026-12-27:

| | V8 | standalone before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| `a.slice()` | 0.01 | 0.26 | 0.13 | 0.40 | 0.14 |
| `a.concat(a)` | 0.08 | 0.51 | 0.20 | 0.77 | 0.17 |
| `[...a]` | 0.01 | 0.38 | 0.27 | 0.49 | 0.19 |
| `[...a, x]` | 0.03 | 0.40 | 0.24 | 0.51 | 0.21 |
| `Math.max(...a)` | 0.08 | 0.76 | 0.59 | 1.03 | 0.75 |

The last linear pair comes from an earlier run of the same day: the machine was busy during that row. The program of 19 such
functions grows by 0.4 % (126,773 to 127,288 bytes) and 0.3 % (190,212 to 190,753).

What is left of a spread is GetIterator: the search for `Symbol.iterator` and for `next`.

- `tests/issue-10025-array-ranges.test.ts`: 71 tests, each compared with the JS engine on both backends.
- 960 random programs of 24 steps each (species, holes, getters, frozen arrays, inherited elements, changed iterators) answer as
  Node does on both backends.
- 22 older test files of arrays, iterators and species pass but for two tests that fail without the change too
  (issue-8070 "a method the realm does not model", issue-9198 "with converts index and value first").
- An independent review found that a species answering an empty array of a huge `length` made the copy reserve all of it;
  repaired, with a test.
