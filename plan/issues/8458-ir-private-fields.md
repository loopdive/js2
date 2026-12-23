---
id: 8458
title: "Prepared IR path: private fields, their values in the object's list of private elements"
status: done
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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

## Results (2026-12-22, standalone, `prepared-program-required`)

| Run | Before | With this step |
| --- | --- | --- |
| Files whose last blocker was a private field (793) | none, by the list's definition | 669 pass |
| Guard, 554 files (194 skipped), main cf1d8e8887 | 360 pass | 360 pass, none lost |
| `scripts/prepared-byte-identity.mts`, 805 rows, 2f5f7b7663 | | 805 identical |

All three ran on the source of 3180b3d333 (2f5f7b7663, PR 8491, merged in). 46 of the 669 first ran past the 60 s
limit on a loaded machine and passed when repeated with 300 s.

Of the 124 that do not pass, the largest groups are a direct `eval` in a field initializer (43), a class inside a
function, class or block (36; #8421), a logical assignment to a private name (9), and an escape of a newer Unicode
version in a private name (8). A class inside a function, class or block compiles since #8421 (2026-12-23: its initializers
are closures, #8336); those 36 were not run again.

**Receivers.** Of 52 kinds of object given to a class whose base returns its argument, 49 answer as Node: plain, frozen
and sealed objects, functions, classes, built-ins, Proxies, wrappers, collections, buffers, iterators, promises. The
other three (Symbol and BigInt objects, `WeakRef`) could not be made on this path.

**Time**, CPU ms without the compile, best of three, private (public), on d169ffaeed:

| Instances or calls | Construct | Construct and keep | Read | Write |
| --- | --- | --- | --- | --- |
| 1,000 | 0.2 (0.6) | 0.6 (1.0) | 0.1 (0.1) | 0.1 (0.2) |
| 16,000 | 0.6 (4.6) | 6.0 (12.0) | 0.3 (0.4) | 0.3 (0.5) |
| 100,000 | 3.2 (29.2) | 98.3 (171.9) | 2.0 (2.5) | 1.9 (2.4) |

Construction is cheaper than a public field's; the likely reason, not measured, is that a private field needs no
property definition.

**Bytes** for one more (unoptimized), private (public): field of a base class 191 (128), of a derived class 192 (274),
a read 30, a write 32. A program with private methods only grows by 22 bytes: the node has one more field.

**Limits.** Refused by name: an auto-accessor, a static block, a private name in a computed key, a logical assignment
to a private name. `o?.#x` is TypeScript's own error.

**Refused now, compiled before:** a class nothing reads that declares both a private field without an initializer and an
auto-accessor (`class C { #x; accessor y; }`): the field gives it an initializer unit, and the auto-accessor has no
lowering. No test262 file has both.

**Not good yet:** adding private elements of many evaluations of one class expression to the same object takes quadratic
time, since each looks through the ones before it (4,000 evaluations: 96 ms). A method with 2,000 references to private
names makes a function V8 has no code space for, which ends the process.
