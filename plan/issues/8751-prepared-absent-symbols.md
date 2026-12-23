---
id: 8751
title: "Prepared IR path: a Symbol key that a partly held built-in object does not own is a known miss (`Array.from(new ArrayBuffer(7))`)"
status: in-progress
assignee: ttraenkler/session-j
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8350, 8426, 8687]
---

# #8751 — Symbol keys a partly held built-in object lacks

## Problem

`Array.from(new ArrayBuffer(7))` is `[]`. On the Prepared path it aborts at run time (main 60e79b10b5, 2026-12-23), and so
do `Array.from` of a DataView, a Date, a RegExp and `Math`, `Uint8Array.from(new ArrayBuffer(7))` and
`for (x of new ArrayBuffer(7))`, which is a TypeError.

Cause: each reads `@@iterator` of the object. The realm holds only some of the properties of `%ArrayBuffer.prototype%`, so
a key it has not stored may still be one it left out, and the read aborts. For a well-known Symbol only one such miss is
known: `%TypedArray%.prototype[@@toPrimitive]`, a case written by hand. (#8350 did the same for constructors.)

The catalog knows better. It lists the Symbol keys of every such object whole, with seven exceptions: `Date.prototype`'s
`@@toPrimitive`, four of `RegExp.prototype`'s methods, `%IteratorPrototype%`'s `@@dispose` and the tag a host gives the
global object. Every other Symbol that is not listed is certainly missing.

## Implementation Plan

- `src/runtime/contracts/absent-symbols.ts` (new): `absentSymbolIds(id)`, the well-known Symbols the object `id` does not
  own, derived from its catalog row. `UNLISTED` names the exceptions, so a new row needs no entry.
- `src/backend/wasmgc/resources/native-builtin-functions.ts`: the shape of a partly held object takes them. The case for
  `%TypedArray%.prototype` goes.
- `src/runtime/wasmgc/values/symbol-realm-bodies.ts`: `symbolStorageIsComplete` tests one bit mask per object in place of
  one comparison per Symbol.
- `src/backend/wasmgc/program/native-realm.ts`: `symbolKeys`, whether the program can hold a Symbol. Without one the test
  is left out, so such a program does not grow.
- `symbolKeys` and `absentSymbolIds` have the names PR 8503 (#8426) uses. Its table `ABSENT_SYMBOLS` lists the absent
  Symbols of two objects by hand and is no longer needed once both are on main.
- Code quality: no list of absences, one special case fewer, no second predicate.

## Acceptance criteria

- The programs above agree with node, and so does a program that puts an `@@iterator` on `ArrayBuffer.prototype`.
- `Date.prototype[Symbol.toPrimitive]` and the unlisted RegExp methods keep their abort.
- A test compares the derived list with node's objects, so that a catalog row cannot leave a Symbol out unnoticed.
- `Array/fromAsync/asyncitems-arraybuffer.js` and `Array/from/items-is-arraybuffer.js` pass; no pass is lost in the files
  that read a Symbol of these objects.
- Programs of `prepared-byte-identity.mts` without a Symbol keep their bytes.
