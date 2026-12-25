---
id: 9295
title: "Prepared path: a define at an index of a String object"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7561, 8166, 8523, 9082]
---

# #9295 — A define at an index of a String object

## Problem

A character of a String object is an own property that the realm does not store (§10.4.3.5).

- `Object.defineProperty(new String("ab"), "0", …)`, a class field of that name and the define of a proxy's target
  stopped at run time, also where the define only had to throw.
- `Reflect.defineProperty(new String("ab"), "0", { value: "a" })` answered `true`, as it should, but stored a second
  property: `Object.getOwnPropertyNames` then listed "0" twice.

## Implementation Plan

- In `dynamic-define-property.ts` both defines ask one step, `characterTakes` (§10.4.3.2 step 2): the character's
  descriptor allows the new one (`allowsChange`, #9082) or not. Nothing is stored in either case.
- `definePropertyOrThrow` writes that answer and a TypedArray element's by one helper, and `byStorage` picks the arm for
  both defines.
- `unlessStringObject` already takes an answer in the abort's place; `unlessUnheldKey`, left with one caller, goes.

Code quality: no new predicate beside `allowsChange`; one shape for the two kinds of properties that are not stored.

## Result

- `Proxy/defineProperty/trap-is-missing-target-is-proxy.js` newly passes. Of 118 related files, run before and after,
  none is lost.
- The 805 programs of `scripts/prepared-byte-identity.mts` are byte-identical.

Open:

- `Object.defineProperties` of a String object with characters, and attributes that are a proxy, stop by name as before.
- `map`, `filter` and `flat` whose species makes a String object still store a second "0" where Node throws: they
  define by another way than this one.
