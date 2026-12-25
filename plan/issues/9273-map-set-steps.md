---
id: 9273
title: "Map and Set: cheaper look-ups and additions, and entries iterated without an array in the program"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: medium
task_type: performance
area: runtime
goal: performance
related: [8482, 8979]
---

# #9273 — cheaper steps of Map and Set

## Problem

A program that fills and reads a Map and a Set with small integers takes 280 ms on the Prepared path. The storage is
right (a hash index over vectors in insertion order), but each step does more than it has to:

- a Set writes each key into two vectors;
- a look-up calls the general comparison for a key that is the same reference;
- a small integer is unwrapped, turned into a float and hashed by its 64 bits.

Measuring it showed a wrong result, too: `for (const [k, v] of map)` ends with `unreachable` in a program that writes
no array. An entry is an Array, but nothing reserved what iterates one.

## Implementation Plan

- `src/runtime/wasmgc/values/realm-collection-bodies.ts`: a collection without values of its own has one vector as its
  keys and its values, so every reader stays as it is; `put` adds a value only where the two differ. `find` compares the
  references first.
- `src/runtime/wasmgc/values/key-hash-body.ts`: a small integer is hashed directly. A boxed number that equals an int32
  gets the same hash, because both are one key.
- `src/ir/objects/source-plain-objects.ts`: `reserveIterators` reserves the Array of an entry and its iterator where the
  program names Map and iterates something, or reads a member `entries`. What iterates its argument is asked of the one
  list there is (`ITERATING_STATICS`), so `Object.fromEntries(map)` and `Promise.all(map)` find an iterator, too.

Acceptance: the tests of the collections pass; the official tests of Map, Set and the weak collections answer as on
main; the size of a program that iterates only a Set does not grow. Quality: no second kind of storage, no second look-up.

## Result

Best of 9 runs, WasmGC, wasm-opt O3, 4-core cloud machine, 2026-12-25:

| | before | after |
| --- | --- | --- |
| `Set.add`, 800,000 calls | 29.6 ms | 23.5 ms |
| `Map.get`, 800,000 calls | 26.4 ms | 23.0 ms |
| the whole program | 280 ms | 273 ms |

The iterator of an Array is in every program that iterates a Map now. Such a program without an array and without a
pattern grows: `for (const e of map) sum += e[0] * e[1]` from 64,935 to 86,418 bytes (37,446 to 56,850 with wasm-opt O3).
Leaving it out needs a proof that nothing iterates the entry, also not a function it is given to.

Not covered, and as on main: `const { entries } = set`, `new globalThis.Map()` and `Map.groupBy` in a program without an
array.

Tried and dropped: proving the types of the keys and values of a Map and leaving out their boxes. A version written by
hand gained 2 to 5 % for the whole program. Most of the time of `Map.get` is in the call through the property and in
the general treatment of what it answers.

`tests/issue-8482-ir-collection-hash-index.test.ts` counts comparisons. Small integers need none any more, so it counts
with fractions.

Of the 911 official tests of Map, Set, WeakMap, WeakSet, WeakRef, FinalizationRegistry and their iterators 890 pass on
the IR path, and the 25 of `Object.fromEntries`. The others fail on main for reasons of their own: `Map.groupBy`, a second
realm, and `Map/valid-keys.js`, which runs out of memory in the local worker.

## Review

An independent review compared about 50 programs with node on WasmGC and linear memory and found no wrong answer. It
found that `Object.fromEntries(map)` still ended with `unreachable`, a size stated wrongly, two tests that proved nothing
new and a function whose local another one declared. All are fixed.
