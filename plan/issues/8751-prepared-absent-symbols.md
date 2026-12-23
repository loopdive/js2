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
related: [8350, 8426, 8687, 8758, 8762]
---

# #8751 — Symbol keys a partly held built-in object lacks

## Problem

`Array.from(new ArrayBuffer(7))` is `[]`. On the Prepared path it aborts at run time (main 60e79b10b5, 2026-12-23), and so
do `Array.from` of a DataView, a Date, a RegExp and `Math`, `Uint8Array.from(new ArrayBuffer(7))` and
`for (x of new ArrayBuffer(7))`, which is a TypeError.

Cause: each reads `@@iterator` of the object. The realm holds only some of the properties of `%ArrayBuffer.prototype%`, so
a key it has not stored may still be one it left out, and the read aborts. For a well-known Symbol only one such miss is
known: `%TypedArray%.prototype[@@toPrimitive]`, a case written by hand. (#8350 did the same for constructors.)

The catalog knows better. It lists the Symbol keys of every such object whole, or
`realm-unlisted-members.ts` names the ones it leaves out. Every other Symbol is certainly missing.

## Implementation Plan

- `src/runtime/contracts/absent-symbols.ts` (new): `absentSymbolIds(id)`, the well-known Symbols the object `id` does not
  own, derived from its catalog row and `realm-unlisted-members.ts`, which already lists what the rows leave out. Two
  exceptions stand in neither: `%IteratorPrototype%`'s `@@dispose` and the tag a host gives the global object.
- `src/backend/wasmgc/resources/native-builtin-functions.ts`: the shape of a partly held object takes them. The case for
  `%TypedArray%.prototype` goes.
- `src/runtime/wasmgc/values/symbol-realm-bodies.ts`: `symbolStorageIsComplete` gives each object a bit mask of what it
  lacks, one bit of which stands for a program's own Symbols. This replaces two loops over the objects.
- No "the program holds a Symbol" flag: the realm reads `@@toPrimitive` itself where an array's length is set to an object
  (`realm-array-length.ts`). The first version had the flag, and the review found that it broke this read.
- PR 8503 (#8426) has a hand-written table for two objects, `ABSENT_SYMBOLS`. It is not needed once both are on main.
- Not here: `list.length = value` of an object without its own `valueOf`. On main it is a wrong TypeError for `{}` and
  the abort for an ArrayBuffer or `Math`; now it is the wrong TypeError for these too, as the read of `@@toPrimitive` no
  longer stops the program first (#8758).
- Code quality: no list of absences, one special case and one loop fewer, no second predicate.

### The Symbol keys the catalog rows do not list

What `typeof object[key]` does before and after this change, 2026-12-23:

| Object | Key | Named in | Program |
|---|---|---|---|
| `%Date.prototype%` | `@@toPrimitive` | `realm-unlisted-members.ts` | aborts by name; so does `new Date(0) + ""` where the program holds a Symbol |
| `%RegExp.prototype%` | `@@match`, `@@matchAll`, `@@replace`, `@@search` | the same | aborts by name |
| `%GlobalObject%` | `@@toStringTag`, the host's | `absent-symbols.ts` | aborts by name |
| `%IteratorPrototype%` | `@@dispose` (ES2026) | `absent-symbols.ts` | answers `undefined`, as node 22 does; ES2026 has a function there |

## Acceptance criteria

- The programs above agree with node, and so does a program that puts an `@@iterator` on `ArrayBuffer.prototype`.
- `Date.prototype[Symbol.toPrimitive]` and the unlisted RegExp methods keep their abort.
- A test compares the derived list with node's objects, so that a catalog row cannot leave a Symbol out unnoticed.
- `Array/fromAsync/asyncitems-arraybuffer.js` and `Array/from/items-is-arraybuffer.js` pass; no pass is lost in the files
  that read a Symbol of these objects.
- Programs that hold none of these objects in part keep their bytes; the others change by the mask.
