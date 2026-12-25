---
id: 9025
title: "Prepared path: instances of classes get compact records and site caches"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [6934, 6935, 7983, 8857, 8948]
---

# #9025: hidden classes for `class`

## Problem

[8857](8857-sloppy-record-sites.md) gave the constructors of sloppy code compact records and a cache at each named
site. It measured Octane, which has no `class`. A program written with classes gets neither: its instances are hash
tables, and each read of a field tests the receiver for every kind of value first. Measured on main `7818848799`:
richards written with classes takes 50 times as long as V8, n-body about 30 times, a binary tree 13 times.

Four predictions fail, none of them for a reason of semantics:

1. A named read is one checked Get only if the program can obtain a prototype of every primitive the receiver may be
   (`primitiveBase`). A program that mentions neither `String` nor `Object` pays for a chain over the kinds instead, and
   the site specialization recognizes only the checked Get.
2. A module gets records only if it holds an object literal of three fields (`js.object.try-initialize-fresh-three`).
3. The entry of a class tests for `new` before it forwards, and a class with methods reaches its binding through a copy.
   Both hide the constructor from `compact-record-sites.ts`.
4. A `new` site that calls the shared `__construct:<n>` does not allocate itself, and the shared allocation reads its
   constructor from a parameter.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/program/dynamic-member-reads.ts` | `sharedReadBase`: a primitive none of whose prototypes the program can obtain reads through an empty object without a prototype, so the key misses. `sharesRead` keeps out the names that such a primitive answers itself (`hasOwnProperty`) |
| `src/ir/program/dynamic-member-access.ts` | the one checked Get no longer asks for a held prototype or for three kinds, and every such site calls the shared cold base |
| `src/backend/wasmgc/program/local-origins.ts` | new: `inspect` of `compact-record-sites.ts` moves here, walks with the existing `inspectReceiverSites` and learns to follow copies between locals |
| `src/backend/wasmgc/program/call-operands.ts` | new: where an operand of a call is computed. The backward walk of `receiver-arguments.ts` moves here, for both |
| `src/backend/wasmgc/program/shared-constructions.ts` | new: which constructors the calls of a shared construct function pass |
| `compact-record-sites.ts` | an allocation has a list of constructors; it makes records if at least half of the known ones are small |
| `compact-records.ts`, `native-realm.ts` | the literal initializer is optional |

**Why no guard changes:** all of this only decides where records are allocated and which reads are written as the
checked Get. Each access still tests the object, its shape and the key, and takes the general path otherwise. The base of
an unheld primitive must not name `%Object.prototype%`: that one name brings the whole Object family into the realm,
while the rest of the legalization has already decided that the realm holds none (a first version did, and `"" + {}`
ended in a trap).

**Quality criterion:** no second recognizer for classes; the new modules hold one question each.

**Acceptance criteria:** each row of `tests/issue-9025-class-instance-records.test.ts` agrees with node; Octane and
Acorn keep their bytes; the class programs below get faster.

## Result (2026-12-24)

Time of one call in ms, node 22.24, best of nine, `wasm-opt -O3`, a shared 4-core machine. The programs are small
benchmarks written with `class`, without type annotations.

| Program | Main | This change | V8 | Bytes |
|---|--:|--:|--:|--:|
| richards | 932 | 310 | 17.6 | 113,721 → 134,908 |
| binary tree | 47.1 | 22.5 | 3.7 | 41,634 → 59,266 |
| six shapes, one `area()` | 19.5 | 12.0 | 3.9 | 58,731 → 72,371 |
| n-body | 60 | 58 | 2.1 | 55,896 → 71,791 |

- richards, deltablue, raytrace and splay of Octane and the pinned Acorn keep their size and results: they hold the
  prototypes already and have no `class`. Acorn: 23 of 23 trees, 2 of 2 API cases.
- 787 test262 files on the IR path (a random sample of the folders of expressions, classes and ten built-ins,
  and the files about ToPrimitive): the same verdict for each as on main.
- 22 random programs that convert instances, objects and primitives to strings, numbers and keys without naming a
  built-in: the same answers as node.
- 72 random programs of classes, with prototypes, accessors, deletions and frozen objects changing while the sites are
  warm, against node: the same answers as main. Seven end differently from node on both sides (an accessor that calls
  itself overflows the stack uncaught, or the abort of an accessor form the realm lacks).
- `tests/issue-7983-compact-records.test.ts` had a row for a module without records that relied on reason 2. Its
  constructor is now wider than a record.

**Not covered yet:** a class with field initializers or with `extends` allocates ordinary objects. n-body reads its
objects from an array and boxes each number it stores in a field, which records do not change.
