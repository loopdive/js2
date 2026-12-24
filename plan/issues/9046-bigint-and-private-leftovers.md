---
id: 9046
title: "Prepared path: toJSON of a BigInt, BigInt property names, for-in into any target, private elements of non-extensible objects"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7732, 8113, 8363, 8385, 8458]
---

# #9046 — Four small gaps of ES2020 and ES2022

## Problem

Seven test262 files of ES2020 and ES2022 are open for four gaps (CI run of `cbb0964c`, 2026-12-24):

1. `JSON.stringify` never asks a BigInt for `toJSON` (§25.5.2.2 step 2 does, for an Object or a BigInt). Three files.
2. `{ 1n() {} }` is refused, so is every BigInt literal as a property name. One file.
3. `for (o.x in v)`, `for ({ length: n } in v)` and `for (this.#x in v)` are refused; a for-in head had to be a name. One
   file, and valid ES5.
4. An object that is not extensible still takes private fields and methods. Two files.

## Implementation Plan

1. `throughToJson` (`dynamic-json-stringify.ts`) admits a BigInt where the program holds an object it reads through; the
   read is `getV`, taken out of `invokeThen`.
2. `phase1PropertyName` answers the decimal value of a BigInt literal; `propertyKeyFunctionName`, which had that rule and
   a copy of the others, asks it, and so does `propertyKey` of the object patterns.
3. A for-in head is a name, a call or any other assignment `target`, which `assignForHead` stores as a for-of head does.
   It replaces the head's `throughRecords`: a name the `with` records may hold is such a target.
4. `private-field-add` and `private-elements-add` answer 0 for an object whose flags say it is not extensible, so the
   TypeError of their callers covers it. A proxy is never asked.

Acceptance: the forms agree with node, or for 4 with test262; no test262 file is lost; programs without these forms keep
their bytes; no second copy of the property name rule and one store for both loop heads.

## Result

Measured on 2026-12-24, on top of the branch of #9032: the seven files pass. In a run of 347 test262 files (all of `JSON`,
for-in, the class elements that use what changed, and a sample of 120 others that hold for-in, BigInt keys or frozen
objects), none that passed in the CI run of `cbb0964c` is lost. The 805 programs of `scripts/prepared-byte-identity.mts`
keep their bytes. About 60 more programs, 16 of them writes through a for-in head to something the compiler treats as
constant, agree with node.

- `for ([a] in v)` compiles, but stops at run time where the program has no iteration of strings (#9010).
- Tests of #7350, #7354, #8385 and #8458 expected a refusal, or that a frozen object takes private elements; they now
  expect the new behaviour. #8115 expected a refusal of a for-of over a Number, which main already compiles.
- Node 24 still adds private elements to an object that is not extensible, so that test has hand-written expectations.
