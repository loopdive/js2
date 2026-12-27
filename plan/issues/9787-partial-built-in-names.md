---
id: 9787
title: "Own names of built-ins held in part, and Object.freeze of the global object"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: test262-conformance
related: [8718, 9011, 9249, 9306, 9730, 9773]
---

# #9787: Own names of built-ins held in part, and `Object.freeze` of the global object

## Problem

A program holds only the properties of a built-in that it can reach. Two files of `staging/sm` ask for more than that
and stopped (census with the real harness, 2026-12-26):

- `TypedArray/prototype-constructor-identity.js`: `Object.getOwnPropertyNames` of `%TypedArray%.prototype` in a variable
  (`js.object.own-names` refused each object held in part).
- `extensions/set-property-non-extensible.js`: `Object.freeze(this)` (`js.object.set-integrity` refused the global
  object, whose storage lacks some globals).

## Implementation Plan

- **Names.** The catalog knows every own name of a built-in object (`unstoredOwnKeys`). `namesBesideUnstored`
  (`own-key-walk-bodies.ts`) lists the names the realm left out, then the keys the object stores. No program changed a
  property that was left out, since every access of one stops. It shares the check of the stored keys with the walk of the global object
  (`storedKeysAfterNames`). The names are reserved as literals only where a program lists names.
- **Integrity.** SetIntegrityLevel visits the keys the global object stores (`integrityKeys`). It asks the realm's key
  table (#8718) for a declared key whose binding is not the property, and stops there: a write of that name would not
  ask the object. Two things keep that rare:
  - a new key state `fixed`: a function whose binding no code writes, so there is nothing to freeze;
  - `Object.freeze(this)` in the source makes the `var`s of loops and blocks properties too (as `with (globalThis)`
    does).
- **Held built-ins.** A define that gives a property no value (`{ writable: false }`) replaces nothing, so it no longer
  stops for a built-in that a bare name reads (`beforeEffectiveWrite`, `replaces`).

Quality: no second walk and no second list of names; `withGlobalObject` becomes `bindsEveryVar` instead of a second
flag beside it.

## Acceptance criteria

1. Both files pass on the IR path, and no file that lists names or sets an integrity level changes to not passing.
2. `tests/issue-9787-partial-built-in-names.test.ts` agrees with Node.

## Left

- `Object.isFrozen(this)` after `Object.freeze(this)` stops: the realm does not know the attributes of a global that its
  storage lacks.
- `Object.freeze(this)` stops where the program has a declared name whose binding is not the property: a function that
  code writes or that a `var` repeats, a `for`-`of` or `for`-`in` head, a `var` pattern, and a loop's `var` where the
  object is frozen through an alias or a parameter.

## Result

- Both files pass. Of 479 test262 files that name `freeze`, `seal`, `getOwnPropertyNames` or define on the global object,
  472 pass, and the 7 others fail without the change too.
- The names agree with Node 25, but for the methods it lacks (`getOrInsert`, `Math.sumPrecise`, …).
- Joined with #9741, a built-in of another realm lists its names too, where it stopped before
  (`tests/issue-8781-second-realm.test.ts`).
- A program with `Object.getOwnPropertyNames` and `testTypedArray.js` grows by 406 bytes of 630,658.

## Review

A fresh agent compared about 95 programs with Node and found no wrong answer. Its remarks on the code are applied: one
table (`COMPLETED_RECEIVERS`) names what a realm serves for its own objects and refuses for another's, and a define of
attributes alone has no test of held built-ins. Not taken: one selector for the reserved literals and the listed names,
since the literals are chosen before the realm's properties are; they are a superset from the same function
(`unstoredOwnKeys`).
