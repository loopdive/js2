---
id: 9125
title: "Prepared path: classes with fields define them directly and get compact records"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [8336, 9025]
---

# #9125: hidden classes for `class` with fields

## Problem

[9025](9025-class-instance-records.md) gives instances of classes compact records. A class with field initializers
(`class P { x = 0; }`) gets none, and each of its fields costs a helper object. Measured on 9025 merged with PR 8393,
three fields, 2,000 instances: 2.2 ms with the initializers, 0.57 ms without them.

1. `defineElement` builds a record of `value`, `enumerable`, `configurable` and `writable` for each field of each
   instance, only for `js.object.descriptor-define` to read the four back.
2. The entry of the class runs the field initializer before it forwards to the constructor.
   `compact-record-sites.ts` took the first call after the `if` for the constructor, so it recognized none.

## Implementation Plan

| Module | Change |
|---|---|
| `object-static-bodies.ts`, `native-descriptor-readers.ts` | new realm function `js.object.define-element-data(object, key, value, word)`: DefinePropertyOrThrow of a data property whose attributes are known. The same define as behind `descriptor-define`, so functions, wide objects and refusals behave as before |
| `define-data-property.ts`, `class-values.ts` | `emitDefineDataProperty` takes the contract; `defineElement` uses it for a value on an ordinary home. Accessors and homes of any kind (a derived class) keep the descriptor object |
| `compact-record-access.ts` | the write arm of the records also defines: it tests the attributes instead of the receiver and asks no prototype |
| `compact-record-sites.ts` | `constructorParts` answers which functions `new` runs on the object, `writtenKeys` what each writes; the predicted layout has the keys of the initializer, then those of the constructor. A class without a constructor has the first alone |

**Quality criterion:** no second write arm for records and no second recognizer for constructors.

**Acceptance criteria:** each row of `tests/issue-9125-class-field-records.test.ts` agrees with node; Octane and Acorn
keep their bytes; the sample with fields is as fast as the one without.

## Result

Measured 2026-12-24 on 9025 merged with PR 8393 (head `11d947539`), `optimizeLevel: 3`, minimum of nine runs on a
busy machine, 2,000 instances of three numbers:

| | Before | After | V8 |
|---|---|---|---|
| with field initializers | 2.2 ms | 0.42 ms | 0.03 to 0.15 ms |
| without them | 0.57 ms | 0.48 ms | 0.06 ms |

A review with fresh context found no wrong answer in 352 random programs, 260 of them with colliding hashes. Its
findings are fixed: a key that cannot be found makes the layout unknown, a define on another object (a class inside an
initializer) no longer counts, both kinds of write go through one matcher (`writtenKeys`), and a class with private
fields gets records too (1.12 to 0.61 ms on the same sample with one private field).

Not covered: the fields of a derived class, whose object the parent constructor may have replaced by any other; a class
with a computed field key; a class made inside a function.
