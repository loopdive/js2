---
id: 8458
title: "Prepared IR path: private fields, a realm collection per field in the class's record"
status: in-progress
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: private-fields
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8336, 8356, 8385]
related: [8421, 8453, 8457]
---

# #8458 — private fields on the Prepared path

## Problem (measured)

A class with a private field that anything reads is refused at select ("has a private name"). In the grouping of #8385
(head 37ee961319, 2026-12-22) that is 582 files with private fields only and 215 with private methods too; 177 more
also need async class methods (#8423, #8433).

## Implementation Plan

1. **Storage** (`classes/private-elements.ts`, extended): the class's record of #8385 keeps, per private field, a realm
   collection from an object to the field's value. It is the mechanism of the brand, which is a collection too, so both
   use one lookup (`findEntry`) and one add (`addToCollection`, a TypeError on a second add, §7.3.28 step 3). Nothing
   the program can reach holds a collection.
2. **Definition** (`classes/class-initializers.ts`): a private field is an element of the ordered field list; the unit
   adds it to its collection where a public one is defined as a property.
3. **References**: PrivateGet, PrivateSet and `#x in o` (§7.3.30, §7.3.31, §13.10.1) go through the reference of
   #8385, whose read and write get an arm for a field. No other module learns of private fields.
4. **Syntax** (`shared/class-syntax.ts`): `privateElements` is the one list of what declares a private name;
   `classFields` drops its exemption for a private field without an initializer, since each now has a lowering.
5. **Remove a limit**: `legalizeFreshOrdinaryRecordWrites` spread a whole run into `push`, which overflows the stack
   for a class with thousands of fields. It collects parts and flattens them.

Known costs, as for the brand: a lookup is a linear scan over the instances of the class, and an entry keeps its object
alive as long as the class. Collections with a real weak or hashed lookup are the realm's to get, for `WeakMap` too.

A class nothing reads that declares `#x;` has an initializer unit now. If it also declares an auto-accessor without an
initializer, it is refused by that name, where it compiled before; no test262 file has both.

Refused by name as before: an auto-accessor, a static block, a private name in a computed key, logical assignment.

Acceptance: the 582 files pass where nothing else blocks, no guard file is lost, a program without a private field
keeps its bytes, and `tests/issue-8458-*.test.ts` agrees with Node. Code quality: no second storage beside the brand's,
no private-field branch outside the initializer unit and the private reference.
