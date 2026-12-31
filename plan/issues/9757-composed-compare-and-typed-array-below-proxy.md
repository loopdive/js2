---
id: 9757
title: "Prepared path: localeCompare of canonically equivalent strings, and a proxy as the prototype of a TypedArray"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [9723, 9735, 9247, 9401, 9748]
---

# #9757 — The last two single files

## Problem

Of the single files of #9735 two are left, both on what #9723 brings:

| File | Stop |
| --- | --- |
| `String/prototype/localeCompare/15.5.4.9_CE.js` | localeCompare of characters without an order |
| `TypedArrayConstructors/internals/HasProperty/abrupt-from-ordinary-has-parent-hasproperty.js` and its twin in `BigInt/` | a proxy as the prototype of a TypedArray |

## Implementation Plan

- **localeCompare.** §22.1.3.12 has canonically equivalent strings compare as 0. Both strings are composed first with the
  library's `normalize` (`js.object.string-normalize`, form NFC). Its tables are 80 KB, so only a program whose source
  spells a text that is not composed, or a combining mark, holds them (`spellsDecomposed`, a fact of the source like
  `resizableBuffers`). In another program such a string stops by name, as before.
- **A TypedArray below a proxy.** `js.object.link-proxy` takes a TypedArray too. It does not become a value of the proxy
  kind, because its element operations need it as an object: `is-proxy` ends its walk at one. HasProperty of a key that it
  lacks goes on at the proxy (`hasAboveTypedArray`, by `whereProxyAbove`, the test #9723 has for primitives, whose result type
  is a parameter now); a canonical numeric string never does (`whereTypedArrayElement`).
- **Code quality.** No new module, no second walk: both parts extend a helper that exists. `converted` folds the two
  places in localeCompare that make a string of a string.

## Acceptance

- The three files pass in the real runner; `tests/issue-9757-*.test.ts` agrees with Node.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes, but those with a decomposed text and a
  localeCompare.

## Limits

- Below a proxy a TypedArray stops at run time where a walk goes on at the proxy: a read or write of a key it lacks,
  `instanceof` and `isPrototypeOf` (unless the match comes before), its use as another object's prototype, and HasProperty
  of an object that inherits from it.
- localeCompare stops by name for a decomposed text that no string or template literal spells: one of a RegExp's source,
  of `String.fromCharCode(0x308)`, or of conjoining Hangul letters that only a concatenation brings together.

## Review

A review with fresh context found a TypeError in place of the stop for `instanceof` and the cycle check of
setPrototypeOf, and `"log" in console` stopping in a program that links no TypedArray to a proxy. Both are fixed, with
tests. Moving onto #9748 showed a third: `in` of a function
below a TypedArray read a brand that only objects have (fixed, with a test).
