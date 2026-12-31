---
id: 9753
title: "Each realm of a program has its own Intl"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [8781, 9218, 9724, 9746]
# 2026-12-26: generated text of the library, as long on main; only some of its lines change. The entry of the prepared
# compile gets the one place where a library joins the Script instead of the graph.
loc-budget-allow:
  - src/stdlib/generated/intl-library.ts
  - src/test262/test262-prepared-entry.ts
---

# The 11 files of `intl402` with a second realm

## Problem

Measured on 2026-12-26 on main c1943e2d28: the ten `proto-from-ctor-realm.js` of the types of Intl and `FallbackSymbol/per-realm.js` do
not compile ("a library's realm has no copies"). They are the last failing files of `intl402` after #9724 and #9746.

- `$262.createRealm().global.Intl` does not exist: a library runs once, in the realm of the program.
- `Reflect.construct(Intl.X, [], newTarget)` takes its default prototype from the realm of `newTarget`, which the library does not know.
- `evalScript` of a text with `const` has no code (#9218).

## Implementation Plan

- `src/ir/realm/realm-library-text.ts` (new) puts the library into the function that holds the code for other realms (#9218), as one more
  text. The library is so compiled once, and the copies of the realm have it as they have that function. The Script runs it at its start,
  and each new realm where it is made. A supply says by `inEveryRealm` that it can do this; only Intl does.
- A program that makes realms takes no compiled library.
- `src/stdlib/intl/construct.ts` (new): `createFromConstructor` for all types. `Locale` and `Segmenter` were classes of the language and
  gave `Object.prototype` where `newTarget.prototype` is no object, also in one realm. Its copy in `third_party/formatjs` goes, and
  `defineType` alone links the prototypes.
- `src/stdlib/intl/other-realms.ts` (new) is a part that only a program with more realms gets. The runs of the library share a list, in
  which each enters its prototypes. The realm of `newTarget` is the one whose `Array.prototype` a new array gets.
- `evalArm` accepts `let` and `const`. Those of a Script are seen by later texts of its realm, so their names may stand in no other text.
  A Script whose name the global object has, and a second run, stop.

Quality: no second copy of the library, no new runtime function, no change for a program without realms but the new shared constructor.

## Result

- The 11 files pass in the test262 runner; compiles take 16 to 75 s of the 120 s allowed.
- 517 more files run: the 273 that make a realm and 244 of `Locale` and `Segmenter`. 481 pass. The other 36 fail on main too, with the same
  causes.
- All 1,306 files of `intl402` outside `Temporal` give the same results as before with the library in node.
- `scripts/test262-worker.mjs` named a list that #9729 removed, so every row of a run for linear memory alone would have ended in a
  ReferenceError.
- In a program with more realms, `new.target.prototype` is read again where it was no object. A getter sees two reads, a proxy three.
- A Script that binds a name that the library reads (`function Map() {}`) gets its own Intl alone, as before. A Script with `const` that
  is given to two realms stops in the second.
- Temporal and the other libraries still exist in the program's own realm alone. No test262 file asks for them in another.
