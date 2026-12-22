---
id: 8480
title: "Prepared IR path: positions of private slots come from the program's object layout, not from a constant"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactoring
area: runtime
language_feature: class-private-elements
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: []
related: [8385, 8458, 8481, 8417]
---

# #8480 — positions of private slots from the program's object layout

## Problem

A Date, a Map, a buffer and every other exotic object of the realm is a subtype of the ordinary object: its six fields,
then the carrier's private slots. Nine carriers read those slots at fixed positions (`OBJECT_FIELD.nextSeq + 1` or the
literal `6`), and six reservation functions repeat the check that the ordinary object has exactly six fields.

Private class elements (#8385, #8458) and weak entries (#8481) need one more field on the ordinary object, and only in
the programs that use them. With fixed positions that field cannot exist.

## Implementation Plan

- **Module.** `src/backend/wasmgc/resources/native-slot-carriers.ts` owns the two facts: `firstSlot(object)`, the
  position of the first private slot, read from the reserved type of the ordinary object; and `reserveSlotCarrier`, the
  reservation of a final subtype that holds given slots after the ordinary fields.
- **Bodies.** The slot tables of `realm-{buffer,collection,iterator,generator,promise}-bodies.ts` become offsets from
  the first slot. The operands of a body carry `firstSlot` next to the carrier's type. The one-slot carriers (Date,
  RegExp, primitive wrappers, the derived constructor's bag, the ASCII method's bag) lose their constant and use the
  first slot itself.
- **Removed.** Six copies of the subtype reservation and of the field-count check (buffers, collections, iterators,
  generators, promises, one-slot subtypes) become calls of `reserveSlotCarrier`; `createPromiseCarrierType`; the unused
  `REALM_ORDINARY_STATE_FIELD` and `REALM_WRAPPER_STATE_FIELD`.
- **The storage fields.** `ordinaryObjectStorageFields` alone writes the ordinary object's own fields. The allocation of
  a primitive wrapper and `StringCreate` had them written out by hand and call it now.
- **The heritage link.** `buildLinkConstructorHeritageDefinition` copies the bag's ordinary fields; it copies as many as
  the layout has.
- **Not in this change.** The ordinary object gets no new field, and no option for one: the first user (#8385) adds it.
- **Correctness.** No byte of any program changes.
- **Code quality.** No position constant of a private slot remains; one function reserves a slot carrier; no parameter
  that has only one possible value beside `firstSlot` itself, which #8385 varies.

## Result

Measured on 2026-12-22 against main f1df84e337:

- **Bytes.** All 805 rows of the byte-identity fixture are identical. So are 25 small programs that use each carrier:
  Date, RegExp, Map, Set, WeakMap, WeakSet, ArrayBuffer, DataView, typed arrays, array, Map and String iterators,
  promises, generators, String, Number and Boolean objects, derived constructors and the ASCII method bag.
- **A wider object.** In a scratch copy the ordinary object got a seventh field, `null` in every new object, by one line
  in `createOpenObjectDeclaration` and one in `ordinaryObjectStorageFields`, and nothing else. The same 25 programs and
  50 mixed ones of the reviewer behave as they do without it (12 of the 50 are refused in both), and of 554 guard files of test262 the same 360 pass (real
  harness), none lost. The trial is no part of the change.
- **What earlier trials had to patch.** The first one found the heritage link, which copied exactly six fields. It also
  had the allocation of the primitive wrappers patched by hand; that patch hid a finding, which the review made: the
  allocation wrote the six fields itself.
- **Tests.** `tests/issue-8480-object-layout-positions.test.ts` builds 28 bodies with six and with eight ordinary fields
  and compares every slot access, and checks the fields that the heritage link copies.
- **Left for #8385.** The primitive wrappers are declared by `createOpenObjectSubtypeDeclaration`, from the constant
  declaration of the ordinary object: their plan is written before the ordinary object is reserved and authenticated
  against it. A field that only some programs have must reach that plan too.
- **What a wider object loses.** `compact-records.ts` keeps its fast record layout for an object of exactly six fields
  and leaves any other alone. #8385 decides that.
