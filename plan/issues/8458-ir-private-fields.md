---
id: 8458
title: "Prepared IR path: private fields, their values in the object's list of private elements"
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

1. **Storage** (`runtime/wasmgc/values/private-element-bodies.ts`, extended): the node with which #8385 lists a class
   evaluation on an object also holds the object's private fields of that class, an array by the field's index, made
   with the first one added. An element is a property entry, the storage a public property has, so no type is new, and
   one not yet added is null, which no value is. Contracts: `js.object.private-field-find`, `-add`, `-read`, `-write`;
   a read walks the list once. The node's layout stays in that one module.
2. **Static fields** are on the class itself in the same way. Their node's key is the class, not its record, because a
   class can be an instance of itself (`new C(C)` with a base that returns its argument) and then has both kinds.
3. **Definition** (`classes/class-initializers.ts`): a private field is an element of the ordered field list; the unit
   adds it after its initializer where a public one is defined as a property (§7.3.28, a TypeError on a second add).
4. **References** (`classes/private-fields.ts`, new, beside the methods in `private-elements.ts`): a method and a field
   answer PrivateElementFind in one shape, `FoundPrivateElement` (present, read, write). `o.#x`, `o.#x = v` and
   `#x in o` ask only that, so no reference has a branch for a field.
5. **Syntax** (`shared/class-syntax.ts`): `privateElements` is the one list of what declares a private name;
   `classFields` drops its exemption for a private field without an initializer, since each now has a lowering.
6. **Remove a limit**: `legalizeFreshOrdinaryRecordWrites` spread a whole run into `push`, which overflows the stack
   for a class with thousands of fields. It collects parts and flattens them.

Rejected: a realm collection per field in the record (a scan over all instances, which it also keeps alive), a wasm
array of values with a marker for "not yet added" (one more type, and the marker must be told from every value), and
the static fields as slots of the record (a slot cannot tell "not yet added" from `undefined`).

A class nothing reads that declares `#x;` has an initializer unit now. If it also declares an auto-accessor without an
initializer, it is refused by that name, where it compiled before; no test262 file has both.

Refused by name as before: an auto-accessor, a static block, a private name in a computed key, logical assignment.

Acceptance: the 582 files pass where nothing else blocks, no guard file is lost, a program without a private name
keeps its bytes, and `tests/issue-8458-*.test.ts` agrees with Node. Code quality: one owner of the node's layout,
no private-field branch outside the initializer unit and the private reference.
