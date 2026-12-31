---
id: 10737
title: "Every call of a Map's or a Set's method searches two hash tables for the method"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [7933, 8624, 10562]
---

# Calls of a collection's methods without a search

## Problem

`map.has(key)` first looks `has` up among the Map's own properties and then in `Map.prototype`, two searches of a hash
table in the general read, before the call. The small interpreter of the comparison with Rust and Bun keeps its scopes in
Maps, and in a profile of its native build these searches are the largest single function (measured 2026-12-31 on
5d87f1bde9).

## Implementation Plan

- `js.object.try-read-collection-method(object, key)`, beside the probe for the String methods: a keyed collection that
  has no property of its own reads the live data of the prototype it has at that moment. Every other case is a miss, and
  the ordinary read runs.
- `namedRead` picks the probe for the methods that take a key (`COLLECTION_KEY_METHODS`), where the program names a
  collection.
- Reuse: `buildStringPrototypeDataRead` and the new read are one body (`buildPrototypeMethodRead` in
  `prototype-method-read.ts`), which differs in the test of the receiver and in where the prototype comes from.
- Acceptance: the programs of the test print what Node prints; `check:speed` no slower; the String probe's code
  unchanged.
- Quality: no list of ways to change a prototype, no list of methods besides `keyed-collections.ts`.

## Rejected: a proof from the source text

The first version answered the read with the realm's function where the source text shows no way to give an object such a
method (`memberIsRealms`). A review found 27 programs that it answered wrongly, for example
`Object.assign(m, Object.groupBy(…))`, named groups of a RegExp, `m["__define" + "Getter__"]` and
`({ defineProperty: d } = Object)`. The text names none of these properties. The older users of `memberIsRealms` ask the
same question and were not examined here.

## Result

Native build, median of four alternating runs, 2026-12-31, against main 29944d1795 and later:

| Program                            | Before  | After   |
| ---------------------------------- | ------- | ------- |
| `map.has(key)`                     | 13.9 ns | 11.1 ns |
| new scope, one `set`, one `get`    | 40.7 ns | 35.5 ns |
| small interpreter (`interpret.js`) | 11.3 ms | 10.4 ms |

`check:speed` compiles seven of its eight programs to the same code. Octane's crypto gets the read for the `add` of its
big numbers, because the web library that it links holds Maps. Seven comparisons of the same two builds gave 1.00 to 1.01 times the time of main five times, and once each 1.06 and 1.12.

Where the read of the prototype misses, its tests are lost time. One million `has` or `get` calls in one loop, native,
best of 9, the same in three alternating runs:

| Receiver                                         | Before  | After   |
| ------------------------------------------------ | ------- | ------- |
| `class M extends Map {}`, method found one higher | 10.0 ns | 12.1 ns |
| Map with a property of its own                   | 8.2 ns  | 9.3 ns  |
| subclass with its own `has`                      | 9.7 ns  | 7.6 ns  |
| other classes with a `get`, beside a Map         | 6.3 ns  | 6.3 ns  |

The loss of 1 to 2 ns for the first two is accepted: a second step up needs the proof that the first prototype lacks the
key (`proveHashedOwnAbsence`), which the ordinary read already does.

The 140 programs of the first review were run again on both backends. All print what Node prints, except 12 that print
the same on main without this change.

## Review record

A second review by an agent with a fresh context ran 47 more programs on both backends, and several with frozen
built-ins, lockdown and forced misses: no output differs from main. Its findings: the cost of a miss was not reported
(measured above), the test did not show that the read ever answers (it now checks the emitted body), the receiver was
cast twice and the prototype tested for its type instead of null, and two comments said too much. All are fixed. Kept:
the read is also built where a program only names a collection (`typeof Map`), and answers null there.
