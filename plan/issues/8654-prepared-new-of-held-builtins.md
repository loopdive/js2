---
id: 8654
title: "Prepared IR path: `new` and a call of a value holding a built-in constructor (Map, Set, RegExp, Promise, Array, Error, Date, …)"
status: done
assignee: ttraenkler/newheld
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: builtins
goal: ir-full-coverage
sprint: current
related: [7978, 8142, 8441, 8455, 8585, 8653]
---

# #8654 — `new u()` where `u` holds a built-in constructor

## Problem (measured)

`const mk = (u) => new u(); mk(Map)` compiles on the Prepared path and ends at a run-time abort. On main `c0fcd26c95`,
2026-12-23, so does `new` through a value of Map, Set, WeakMap, WeakSet, RegExp, Promise, Array, Date, every Error
constructor, ArrayBuffer, DataView and Proxy, and so does a call of one. Only String, Number, Boolean and Object (#8142)
and the TypedArrays (#7978) work. Deno's `makeSafe` constructs its `unsafe` argument this way.

Each of these constructors is constructed by its family's module when the source names it (`dynamicRealmConstruction`).

## Implementation Plan

**Structure.** One table says which constructors a value may hold; one shared function constructs them.

| Module | Change |
|---|---|
| `src/ir/program/builtin-prototype-keys.ts` | `VALUE_CONSTRUCTORS`: the constructors of ten families, a row per family and none per constructor |
| `src/ir/objects/source-plain-objects.ts` | `constructorValueSurvey`: the constructors the source reads as values, noted by the test the wrappers already had |
| `src/ir/program/dynamic-held-constructors.ts` | the held constructors come from the table. `new`, `Reflect.construct` and a call of an Error or Array constructor ask the shared function `__held_construct(callee, list)` |
| `src/ir/program/dynamic-list-construction.ts` | new: Construct over an argument vector, moved out of `dynamic-builtin-super.ts`, which had it for `super(…)` |
| `src/ir/program/to-primitive-variants.ts` | one row for the shared function, lifted by the mechanism of #7777, as `JSON.stringify`'s serializer is |
| `src/ir/program/dynamic-function-operations.ts` | `reflectConstruct` takes what constructs a built-in target instead of the abort's text |

Rules:

- **Written once.** Written at every site, as the wrappers' constructions are, a program with 19 held constructors grew
  by 120 KB and 2.4 s per `new`. A site now asks whether the callee is a source function, and only for a built-in calls
  the shared function, which answers null for a callee it does not hold. String, Number, Boolean and Object stay at the
  site: they are short, and programs that hold only them keep their bytes.
- **A construction the realm refuses at compile time** (RegExp of a possible object in a program that names `Symbol`) is
  the abort by name inside the shared function, not the refusal of a program that may never construct it.
- **A constructor is held only where a dispatcher exists** (top-level code or a source function). Without one, a program
  that merely lists constructors compiled before and must still compile.
- **A class heritage is no value.** `class M extends Map` alone keeps its bytes.

**Acceptance.** Correctness: `tests/issue-8654-new-of-held-builtins.test.ts` agrees with node; programs that hold none of
these constructors in a value are byte-identical. Quality: nothing per constructor beyond the family table; one
construction over an argument vector for `super`, `Reflect.construct` and calls; no size-budget grant.

### Neighbours

- #8585 (PR 8571, on hold) shares a whole `new` per operand count. This change fits under it: that function's body calls
  `constructHeldThroughValue`, which is now short. It renames `SharedConversion`'s fields and `sharedConversionCall`, so
  whichever lands second adapts one table row and one call.
- #8455 (PR 8536) gives each built-in called through a value a function of its own. The [[Call]] rungs here are ordinary
  rungs of its ladder.
- #8653 splits off the BigInt arrays' family. The table names its families, so theirs stays with the TypedArrays. Its new
  `case` in `dynamic-builtin-super.ts` is covered by the default of `constructionOfList`.

## Result

Bytes and the best of three compiles in one process, main `c0fcd26c95` against this change, 2026-12-23, 4 cores.

| Program | Bytes | Compile |
|---|--:|--:|
| one `new u(a)` site, Map held | 58,625 → 87,957 | 0.42 → 0.73 s |
| one site, Error held | 27,657 → 49,413 | 0.18 → 0.33 s |
| six sites, Map and Set held | 77,460 → 100,942 | 0.68 → 1.00 s |
| three sites, 19 constructors held | 177,351 → 439,778 | 1.71 → 5.59 s |
| the same and ten more sites | 207,543 → 468,612 | 2.26 → 6.52 s |

The base programs abort where the new ones answer. A further site costs about 3 KB, as on main. The fixed cost is the
constructions' own: iterating any value, converting any value to a string.

Byte-identical: the 805 proving programs (`scripts/prepared-byte-identity.mts`), and nine programs that name these
constructors without holding one, extend them, hold a wrapper or a TypedArray, or use `Reflect.construct` or `bind` on a
source function.

## What stays an abort by name

- **RegExp of an unknown pattern where the program names `Symbol`**, called or constructed. `new RegExp(x)` by name is a
  compile-time refusal there for the same reason, a possible `Symbol.match`. Both need that check at run time.
- `Date(…)` without `new` (needs Date.prototype.toString), and `new Date` of a string (needs its parser).
- `new Set("abc")` through a value where the source shows no iterated string: the realm holds no string iterator.
- `Reflect.construct` with a third argument and a built-in target, and of String, Number, Boolean or Object where the
  program holds no other constructor.
- `new` of a bound built-in (`new (Map.bind(null))`), and of a proxy of one.
- A constructor that only a member read reaches (`m.constructor`, `globalThis[name]`), the program holding it nowhere else.
- `Function`, whose source text is dynamic code.
