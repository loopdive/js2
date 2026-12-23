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
related: [7978, 8142, 8211, 8276, 8297, 8337, 8441, 8455, 8585, 8593, 8653, 8663]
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
| `src/ir/objects/source-held-constructors.ts` | new: `heldConstructorSurvey`, which constructors the program holds, and `constructorUse`, the test the wrappers already had. `programObjects` gains two calls |
| `src/ir/program/dynamic-held-constructors.ts` | the held constructors come from the table. `new`, `Reflect.construct` and a call of an Error or Array constructor ask the shared function `__held_construct(callee, list)` |
| `src/ir/program/dynamic-list-construction.ts` | new: Construct over an argument vector, moved out of `dynamic-builtin-super.ts`, which had it for `super(…)` |
| `src/ir/program/to-primitive-variants.ts` | one row for the shared function, lifted by the mechanism of #7777, as `JSON.stringify`'s serializer is |
| `src/ir/program/dynamic-error-constructors.ts` | `errorOf`: an error's message and cause for any way to make the object, so the shared function writes them once for all plain errors |
| `src/ir/program/dynamic-function-operations.ts` | `reflectConstruct` takes what constructs a built-in target instead of the abort's text |

Rules:

- **Written once.** Written at every site, as the wrappers' constructions are, a program with 19 held constructors grew
  by 120 KB and 2.4 s per `new`. A site now asks whether the callee is a source function, and only for a built-in calls
  the shared function, which answers null for a callee it does not hold. String, Number, Boolean and Object stay at the
  site: they are short, and programs that hold only them keep their bytes.
- **A construction the realm refuses at compile time** (RegExp of a possible object in a program that names `Symbol`) is
  the abort by name inside the shared function, not the refusal of a program that may never construct it.
- **Held only where it can be constructed.** The program must contain a `new` whose callee is neither a realm constructor's
  name nor a name that always holds a source function, or a `Reflect.construct` without a newTarget. Without either, a
  constructor is held only where the source itself shows its call: `Array.apply(…)`, `Error.call(…)`, `list.map(Error)`,
  `var E = Error; E(m)`. So `assert.throws(TypeError, f)` or `x instanceof C` costs nothing. Names are compared without
  their scopes: a parameter and a function of one name count as a value, the safe side.
- **A constructor is held only where a dispatcher exists** (top-level code or a source function). Without one, a program
  that merely lists constructors compiled before and must still compile.
- **A class heritage is no value.** `class M extends Map` alone keeps its bytes.

**Acceptance.** Correctness: `tests/issue-8654-new-of-held-builtins.test.ts` agrees with node; programs that hold none of
these constructors in a value, or construct nothing through one, are byte-identical. Quality: nothing per constructor
beyond the family table; one construction over an argument vector for `super`, `Reflect.construct` and calls; no size-budget grant.

### Neighbours

- #8585 (PR 8571, on hold) shares a whole `new` per operand count. This change fits under it: that function's body calls
  `constructHeldThroughValue`, which is now short. It renames `SharedConversion`'s fields and `sharedConversionCall`, so
  whichever lands second adapts one table row and one call.
- #8455 (PR 8536) gives each built-in called through a value a function of its own. The [[Call]] rungs here are ordinary
  rungs of its ladder.
- #8663 (ready) asks for the same calls and constructions. Open after this change: a call through a parameter or an element
  (`id(Array)(3)`) in a program that constructs nothing through a value.
- #8276 (PR 8352) calls Array through a saved value with a rung of its own; the rungs here answer the same calls.
- #8551 (PR 8599) splits `programObjects` into one survey per concern. `source-held-constructors.ts` is such a survey:
  `note(node, read)` in the walk, `reserve(methodValues)` after it, whose answer sets that split's `iterates`. Its copy of
  `wrapperUse` becomes the import of `constructorUse`.
- #8653 splits off the BigInt arrays' family. The table names its families, so theirs stays with the TypedArrays. Its new
  `case` in `dynamic-builtin-super.ts` is covered by the default of `constructionOfList`.

## Result

Measured 2026-12-23 on 4 cores, best of three compiles in one process: main `6fa09e99ad`, this branch before the review
fix (`705290bc34` with that main merged) and after it.

Programs that construct nothing through a value keep their bytes:

| Program | Main | Before the fix | After |
|---|--:|--:|--:|
| `is(x, C)` = `x instanceof C`, called with Map | 27,093 / 0.18 s | 27,977 / 0.26 s | identical |
| with Map and Array | 30,948 / 0.20 s | 85,561 / 0.92 s | identical |
| with Error | 27,729 / 0.17 s | 48,740 / 0.38 s | identical |
| with nine constructors | 117,925 / 0.92 s | 230,877 / 2.93 s | identical |
| 19 constructors in an array, `new F()` of a source function | 152,923 / 1.29 s | 387,529 / 5.75 s | identical |
| `Array.apply(null, …)` (aborts on main) | 52,809 / 0.29 s | not measured | 53,472 / 0.32 s |

Programs that construct through a value (main aborts when they do):

| Program | Main | Before the fix | After |
|---|--:|--:|--:|
| one site, Map held | 58,824 / 0.39 s | 88,077 / 0.81 s | 88,077 / 0.77 s |
| one site, Error held | 29,534 / 0.20 s | 50,592 / 0.37 s | 50,578 / 0.33 s |
| six sites, Map and Set held | 64,263 / 0.49 s | 104,500 / 1.16 s | 104,500 / 1.05 s |
| one site, seven plain errors held | 58,823 / 0.39 s | 74,483 / 0.65 s | 65,590 / 0.44 s |
| three sites, 19 constructors held | 160,038 / 1.46 s | 395,304 / 5.68 s | 371,110 / 4.35 s |

**What of this is inherent.** A program that names the same 19 constructors (`new Map(x, y)`, …) costs 416,041 bytes and
4.8 to 5.2 s on main, more than the one that holds them; `new Map(a)` by name 86,286 against 83,047 for one held Map. The
growth is the constructions: any iterable iterated once per collection, the pattern compiler (62 kB), ToString of any
value. Not inherent was one copy of the message conversion per error: the plain errors now share it (shared function of
seven: 10,576 bytes before).

**What pays without using it.** A program that ran on main grows only if it has a `new` through a value, or a
`Reflect.construct` without a newTarget, and also reads one of these constructors as a value:
- test262's `built-ins/**/not-a-constructor.js` (`new date.toString()` is a `new` of a member): 128,193 → 136,866 bytes;
- a `new` of a source function through a variable: 105,976 → 115,268 bytes in
  `language/expressions/new/ctorExpr-isCtor-after-args-eval.js`. Its run time goes from about 100 to 115 ns per `new`
  (3 million, best of 6, four runs), the test whether the callee is a source function;
- a `new` of a local that holds a constructor all along (`var C = RangeError; new C(m)`), which main resolves:
  52,493 → 58,127 bytes;
- one that calls a constructor as `Array.apply`, `Error.call` (58,581 → 63,854 bytes), `list.map(Error)` or by a second
  name, where that call aborts on main.

Byte-identical against main: the 805 proving programs (`scripts/prepared-byte-identity.mts`; repeated with the first
table against main `a1f62dc484`, where all sizes are about 500 bytes higher on both sides), and 76 of 88 test262 files with
their harness; the other 12 all have a `new` of a value or a `Reflect.construct`, and no verdict changed.

**Refactoring.** `dynamic-builtin-super.ts` 136 → 73 lines (its construction over an argument vector is now shared);
`source-plain-objects.ts` 641 → 637 with the new question, since `wrapperUse` moved to the survey's module.

## Review

Findings of the adversarial review of `705290bc34`, which found no wrong answer:

1. Conflict with main in `source-plain-objects.ts` (#8643): merged. `programObjects` only calls the survey.
2. Programs that ran already grew and compiled slower: every constructor read as a value was held, and the call rungs of
   Error and Array pulled in the shared function with all constructions. Fixed by the rule "held only where it can be
   constructed"; the tests look for the shared function in five programs that must not have it and six that must. The rest
   of the growth outside that function was `iterates` forced on and the realm's built-in caller, which any held name brings.
   Both follow the same rule now.
3. The list below lacked four aborts. Added with their owners.
4. Comments: the header of `dynamic-list-construction.ts` rewrapped, the one of `dyn.construct` corrected. The shared
   function stays in the table beside `JSON.stringify`'s serializer, which is no conversion either; PR 8571 renames it.

## What stays an abort by name

- **RegExp of an unknown pattern where the program names `Symbol`**, called or constructed. `new RegExp(x)` by name is a
  compile-time refusal there for the same reason, a possible `Symbol.match`. Both need that check at run time.
- `Date(…)` without `new` (needs Date.prototype.toString), and `new Date` of a string (needs its parser) or of an object
  that is no Date (`new u({ valueOf() {…} })`, needs ToPrimitive), as by name: #8297 (PR 8379).
- `new u(...list)`, of a source function too: #8337 (PR 8484).
- `new Set("abc")` through a value where the source shows no iterated string: the realm holds no string iterator.
- `Reflect.construct` with a third argument and a built-in target, even the target itself: #8593 (PR 8578). Also of String, Number, Boolean or Object where the
  program holds no other constructor.
- `new` of a bound built-in (`new (Map.bind(null))`), and of a proxy of one.
- A constructor that only a member read reaches (`m.constructor`, `globalThis[name]`), the program holding it nowhere else.
- A primordials `makeSafe` as a whole. Its `new unsafe()`, copies of the descriptors, `freeze` and `new SafeMap(…)` run (as
  node); it ends at `Object.setPrototypeOf(safe.prototype, null)`, whose receiver is a parameter: #8211 (PR 8296).
- A call through a parameter or an element in a program that constructs nothing through a value: #8663.
- Everything here in a program without top-level code whose functions are all declarations: it has no dispatcher, and a
  constructor in it that no `new` reaches must still compile.
- `Function`, whose source text is dynamic code.
