---
id: 9311
title: "Prepared path: %TypedArray% called and constructed through a value"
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
related: [7978, 8397, 9247]
---

# #9311 — %TypedArray% called and constructed through a value

## Problem

`var T = Object.getPrototypeOf(Int8Array)` is %TypedArray%, whose call and `new` are a TypeError (§23.2.1.1). The realm
stopped at run time instead: for `T()`, `new T()`, `T.call(…)`, `[1].map(T)`, `super(…)` of a class that extends it and
`Reflect.construct(T, …)`.

## Implementation Plan

- %Iterator% already has this behaviour (#8397). Its module becomes `dynamic-abstract-constructors.ts`, which holds
  both abstract constructors: one TypeError, one identity test, one rung of the realm's caller per constructor.
- `dynamic-builtin-construction.ts` (`super(…)`, `Reflect.construct`) asks the same test beside the nine concrete
  constructors, and `dynamic-typed-array-species.ts` drops its own copy of the TypeError.
- Only a program that can hold %TypedArray% as a value gets the rungs, so other programs keep their bytes.

Code quality: no second copy of the test or of the message; the two constructors differ by a name only.

## Result

- `TypedArray/invoked.js` newly passes.
- The 805 programs of `scripts/prepared-byte-identity.mts` are byte-identical.

Open, each stops by name as before:

- `new` of a bound %TypedArray% and of a proxy of it, and `Reflect.construct(T, [], proxy)`.
- %TypedArray% read as an inherited `["constructor"]` after `delete Int8Array.prototype["constructor"]`, in a program
  that names nothing else of `Object`.
