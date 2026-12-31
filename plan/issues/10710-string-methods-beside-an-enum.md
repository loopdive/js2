---
id: 10710
title: "TypeScript calls string methods directly, and small functions stop guessing numbers for nothing"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: none
goal: performance
related: [8624, 9569, 9660, 10161, 10174, 10185]
---

# #10710 — String methods beside an enum

## Problem

TypeScript's compiler, compiled with js2, finds the method anew at each `text.charCodeAt(pos)`, although nothing in it
changes `String.prototype`. The compiler can call the method directly (#8624) where it proves that. Four things are in the way:

1. An enum of TypeScript becomes `SymbolFlags[SymbolFlags["Function"] = 16] = "Function"`. The store under the name
   "Function" counted as a use of the constructor `Function`, which runs code from a text. Every program with such an enum lost the proof.
2. The console library has a part that no analysis proves harmless: it runs `[Symbol.for("nodejs.util.inspect.custom")]`
   of an object. Each `for` that is no `Symbol.for("literal")` pulled it in, also `{ for: 99 }` and `name === "for"`.
3. The object flow took values to be there that are not: what an object inherits for one of its own
   values (`Object.values`, `Object.assign`), the key of a Map's entry for its value, and any object for an array that `map` makes.
   So functions of the language got into tsc's tables, and a call under a computed key could change a prototype.
4. The flow gave up after 100,000 calls under keys that the source does not spell. tsc needs 230,000.

A fifth cost came with #9660: a function that any loop calls counted as called eight times, so nearly every small function
got a second version for numbers. Where the loop does not know the kind of a value, the test at the entry
is one more test. `charCodeAt(pos)` lost by it the short way from a boxed integer to the index.

## Implementation Plan

- `shared/intrinsic-prototype-writes.ts`: a member that is only stored is no reference to dynamic code.
- `compiler/console-library.ts`: the part for `Symbol.for` follows reads and patterns of a member `for`, or a text "for"
  in a program that may hold `Symbol` as a value. `objects/reachable-symbols.ts` already answers the second, and exports it.
- `analysis/object-flow/`: `Machine.owned` reads the properties of an object without its prototypes. `pair` keeps key and
  value apart. `canBeArray` moves to `known.ts`, where both users find it, and leaves out what a literal or a function makes.
  `Set.prototype.keys` gets a row. `Object(value)` gives the object itself, only in the first analysis: Lodash hands
  nearly every value through it, and the second analysis would follow them for minutes. `super()` of a class that extends
  `Object` leaves the object as it is. The limit is 300,000 calls.
- `analysis/parameter-guesses.ts`: the weight of a loop counts by parameter, where the loop knows the kind of the value. The test
  of a number that only makes an index counts nothing. `passedKinds` and `repeatedlyCalled` of `guess-parameters.ts`
  become one walk.
- Acceptance: programs that do change a string method, by each of the ways that are now told apart, still
  look it up; no figure of #9660 gets lost; no function grows past its budget and each question has one place.

## Result on 2026-12-31

Scanner, parser and binder of tsc 5.9.3 over six inputs, wasm-opt level 3, 4-core cloud machine, Node 25, builds in turns
in one run of nine rounds, milliseconds at the lower quartile. Runs vary by about 3 %.

| | main at 50bed423df | this change | V8, another run |
| --- | --- | --- | --- |
| all inputs | 697 | 656 to 674 | 215 |
| the input that only scans | 21.9 | 17.1 | |

The answers are the same. Analysis of Lodash: 6.7 s, 8.3 s before. The loop of #9660 with `clamp`: no slower.

A review with fresh context found four faults of the first version, all fixed and tested: values that code outside the file
stored were left out of `owned`, so `Object.values` could hide a way to `String.prototype`; `undefined` was missing for a
property without a value; Lodash's analysis did not end; and `Symbol.for` in a pattern was not seen.
