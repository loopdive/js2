---
id: 8752
title: "Prepared path: Symbol and BigInt objects (ToObject of a symbol or a bigint)"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: medium
task_type: feature
area: ir
language_feature: primitive-wrappers
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7561, 7732, 7934, 8399, 8634, 8766]
---

# Symbol and BigInt objects

## Problem

ToObject of a symbol or a bigint stops at run time on the Prepared path: `Object(Symbol())`, `Object(1n)`, `this` of a
sloppy function called on one, an array-like reader given one. String, Number and Boolean have their objects (#7561).

**Yield, measured 2026-12-23 on 8df79e2433 (PR 8598 with main 416458961a), standalone, IR path.** Of 208 test262 files a
text search finds (files that name `Symbol.prototype` or `BigInt.prototype`, or box a symbol or a bigint), 27 stop first
at "Symbol objects are not implemented" (16) or "BigInt objects are not implemented" (11). A file may need more after
that, so 27 is an upper bound for these. The search does not see a file that boxes one only in a helper.

Four files of ES2026 stop at the same text on a tree with the open PRs for `Array.fromAsync` and `Iterator.concat`:
`Array/fromAsync/asyncitems-{bigint,symbol}`, `Array/fromAsync/thisarg-primitive-sloppy`,
`Iterator/concat/iterable-primitive-wrapper-objects`.

Not part of this: 7 files need `Symbol.prototype[@@toPrimitive]`, 50 need arithmetic on a BigInt (#7526).

## Implementation Plan

The kernel can hold these objects already: `PRIMITIVE_WRAPPER_KINDS` has five kinds, and the realm issues the types and
the storage bodies of all five (`native-realm-wrappers.ts`). Only String, Number and Boolean are asked for. So a Symbol or
BigInt object is a wrapper like the others, told apart by its type. It needs no realm brand.

Target structure: the list of what ToObject boxes becomes one of five kinds, beside the list of the three constructors
that convert (`NATIVE_WRAPPER_CONSTRUCTORS`), which stays.

| Module | Change |
|---|---|
| `src/runtime/contracts/native-realm-catalog.ts` | the list of the five boxed kinds; the first three keep their selectors |
| `src/runtime/wasmgc/values/primitive-wrapper-bodies.ts` | `SLOT` gets two rows; `create-wrapper` and `wrapper-data`'s slot read take all held kinds, the `valueOf` / `toString` arms the converting three |
| `src/backend/wasmgc/resources/native-realm-wrappers.ts` | the held kinds come from the five |
| `src/ir/program/builtin-prototype-keys.ts` | the constructor a primitive's object belongs to, for every kind: `WRAPPER_OF_PRIMITIVE` and `FAMILY_PRIMITIVES` answer it in one place |
| `src/ir/program/dynamic-object-constructors.ts` | `toObjectOf` boxes both; the abort arms in it, in `dynamic-array-like.ts` and in the sloppy `this` go |
| `src/ir/program/dynamic-symbol.ts`, `dynamic-bigint.ts` | thisSymbolValue and thisBigIntValue also take the object, by its slot; the same for the `description` getter |
| `src/ir/program/dynamic-realm-calls.ts` | `wrapperKindChain` knows the two kinds, for JSON.stringify and ToPrimitive |

- The object's [[Prototype]] is held where the object can be made: `objectWraps` and `canMakeWrapper` answer for the
  family prototypes as for the wrappers.
- ToPrimitive of a Symbol object calls `Symbol.prototype[@@toPrimitive]`, which the realm leaves out. That stays its named
  abort.
- Order: Symbol first, then BigInt, one PR if the second only adds rows.

Acceptance

- Correctness: each form above equals Node, with `typeof`, `valueOf`, `toString`, `description`, `==` and `===`,
  `Object.prototype.toString`, own keys, and the TypeError of a wrong receiver.
- No pass is lost on the 208 files.
- Size: a program that holds neither a symbol nor a bigint is byte-identical; the growth of those that do is measured on a
  random sample.
- Quality: no second list of "primitive with an object", and fewer branches on `isFamilyPrimitive` than before.

## Result

Measured 2026-12-23, standalone, IR path, this change against its base main 83115f319d.

| Run | Base | Change |
|---|---|---|
| the 208 files | 50 pass | 69 pass, none lost |
| ES2026 outside Temporal (310 files) | 173 pass | 173 pass, none lost |
| the 805 proving programs | | byte-identical |
| binary size, random corpus sample without Temporal (136 programs) | 37,343,080 bytes | +0.09 % |
| binary size, every third of the 208 files (57 programs) | 15,404,181 bytes | +0.54 % |
| compile time of the 136 | 558.2 s | 556.5 s |

With main f0aaa67440 merged in, against that main: 53 -> 72 of the 208, none lost, the 805 programs byte-identical.
With @@toPrimitive held (below): 74, none lost; the 805 programs byte-identical to main 3d4df07838.

- Two lists became one: `ProgramObjects.familyPrototypes` is gone, `wrappers` holds all five constructors.
- thisSymbolValue and thisBigIntValue are one function, `thisFamilyValue`.
- The live @@toStringTag of `Object.prototype.toString` came from #8376, which reached main first; this change's own
  version of it was dropped for that one.
- A realm that makes Symbol objects holds %Symbol.prototype% complete (`completeRow`, #8547), so with its non-writable
  @@toPrimitive. That method has no algorithm until #8766: ToPrimitive of a Symbol object is its run-time abort.
- Not done: `Object.prototype.toString.call(o)` of any wrapper object whose prototype was set to null still aborts, as it
  did for a Number object.
