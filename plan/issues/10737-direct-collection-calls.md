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
- `namedRead` picks the probe for the methods that take a key (`COLLECTION_KEY_METHODS`), where the program holds
  collections.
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

Native build, best of alternating runs, 2026-12-31, on 29944d1795 (before, after):

| Program                             | Before  | After   |
| ----------------------------------- | ------- | ------- |
| `map.has(key)`                      | 13.7 ns | 11.2 ns |
| new scope, one `set`, one `get`     | 39.7 ns | 34.9 ns |
| small interpreter (`interpret.js`)  | 11.0 ms | 10.2 ms |

The review's 140 programs were run again on both backends. All print what Node prints, except 12 that print the same on
main without this change.
