---
id: 8634
title: "Prepared realm: one table of object brands, with room for the ones that wait"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir
goal: ir-full-coverage
related: [7352, 7933, 8038, 8114, 8126, 8129, 8365]
---

# One table of object brands

## Problem

A brand says which internal slots an object has (`js.object.has-brand`). Each is one bit of the object's flags word. On
`5b6f098dfe` (2026-12-22) three bits are free and the open PRs want nine. The bits stand in two tables, `REALM_BRAND`
and `COLLECTION_BRAND`, and an open PR adds a third. Nothing compares them:

- `generatorFunction` and `Map` are both `0x100000`. No answer is wrong today, as the first is only on a function's bag
  and is not asked of an object a program holds.
- Two of the open PRs give `WeakRef` and `disposableStack` the same bit in different files. Git merges both, and a
  `WeakRef` would then pass as a `DisposableStack`.

## Implementation Plan

An object has at most one of the brands of a collection, an iterator and the like. These share the seven highest bits,
which hold a number. The others stay bits.

| Brands | Kept as | Why |
|---|---|---|
| `error` … `generatorFunction` | their bits, unchanged | tested inline on hot paths, or together (`dataView`, `typedArray`) |
| `sharedArrayBuffer` | bit 21 (was 28) | tested together with `arrayBuffer` |
| the four iterators, the four collections | numbers 1 to 8 | only ever tested alone |

Bits 22 to 24 stay free. Of the 127 numbers, 119 do.

| Module | Change |
|---|---|
| `src/shared/contracts/realm-brands.ts` (new) | the table `REALM_BRAND` of all brands; the types that keep a union to bits (`anyBrand`) |
| `src/runtime/contracts/native-realm-catalog.ts` | loses the table and passes it on, so that open PRs that import it from there still compile |
| `src/shared/contracts/keyed-collections.ts` | loses `COLLECTION_BRAND` |
| `src/runtime/wasmgc/values/ordinary-object-descriptor-common.ts` | `testBrand`, the one inline test of a brand, and `markBrand`, which gives one to an object that exists; every test and mark written out by hand uses them |
| `src/runtime/wasmgc/values/realm-family-bodies.ts` | `js.object.has-brand` tests a number as well as bits |
| `src/ir/program/dynamic-realm-calls.ts` | `hasBrand`, the one call of `js.object.has-brand`; the six calls written out by hand use it |

- **Setting:** the flags word of a new object is its brand (`nativeObjectHeader`), or `markBrand` adds it with `or`. Both
  hold for a number, as the field is empty before.
- **A union of numbers** does not type-check: `a | b` is a plain `number`, which no brand parameter takes, and
  `anyBrand` takes bits only. A bit among the number's, or a number that does not fit, throws when the table is loaded.
- **No second flags word.** It would cost four bytes in every object, and the ordinary pipeline shares the object's
  layout, so its output would change.

Acceptance:

- A test compares all brands, and the other flags of the word, with each other: no two are equal or share a bit, but for
  numbers, which differ.
- The ordinary pipeline is byte-identical. A program on the Prepared path that neither creates nor tests an object
  with a moved brand, and does not hold `js.object.has-brand`, is too.
- Bytes and compile time of three programs before and after; loops over brand tests are not slower beyond the noise.
- Code quality: one table, one inline test, one mark, one call; a caller does not know which kind a brand is.

## Numbers for the open changes

Each adds its line to `REALM_BRAND` when it lands, not before.

| Brand | Number | PR |
|---|--:|---|
| `asyncGenerator` | 9 | 8433 |
| `regexpStringIterator` | 10 | 8451 |
| `iteratorHelper` | 11 | 8439 |
| `iteratorWrapper` | 12 | 8439 |
| `WeakRef` | 13 | 8551 |
| `FinalizationRegistry` | 14 | 8551 |
| `disposableStack` | 15 | 8561 |
| `asyncDisposableStack` | 16 | after 8561 |
| `rawJson` | 17 | 8581 |

The next free number is 18. `sharedArrayBuffer` (8529) is in the table.

## Result

Measured 2026-12-22 against `5b6f098dfe` (8529), self-checks off, on a machine with other work.

| Program | CPU, best of 3 | Bytes |
|---|--:|--:|
| `TypedArray/prototype/reverse/name.js` with its harness | 34.9 → 33.3 s | 1,092,736 → 1,092,768 |
| `Array/prototype/slice/create-species.js` | 5.3 → 5.1 s | 173,364 → 173,395 |
| `Object/defineProperty/15.2.3.6-4-100.js` | 10.8 → 11.3 s | 334,790 → 334,822 |

The times differ by the noise. The 32 bytes are `js.object.has-brand`, which now tests a number too.

| Loop (median of 7 processes, on `507b37c4b4`) | Change |
|---|--:|
| `Array.isArray` | +4.5 % |
| `for…of` over a Map | +3.5 % |
| `Set.prototype.has` | −2.4 % |
| `Map.prototype.get` | −16.1 % |
| `next` of an array iterator | −28.7 % |
| `Date.prototype.getTime` | −15.9 % |
| element of a TypedArray | −1.6 % |
| no brand (control) | −0.8 % |

The gains are not explained by the change, so they show the noise.

- The ordinary pipeline is byte-identical: 50 outputs of the repository's examples and benchmarks, standalone and WASI.
  The JS host left main with 8057, so there is no output of it to compare.
- Of the 805 programs of `scripts/prepared-byte-identity.mts`, 804 are byte-identical. The other holds
  `js.object.has-brand`.
- `markBagFlag` was a copy of `markObjectFlag` and is gone.
