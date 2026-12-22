---
id: 8350
title: "Prepared IR path: a Symbol key a built-in constructor does not own is a known miss (`{} instanceof Object` in a program with Symbols)"
status: done
completed: 2026-12-21
assignee: ttraenkler/claude-es2025
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7608, 8108, 8288]
---

# #8350 — a Symbol miss on a built-in constructor

## Problem

`var s = Symbol("foo"); var rest = {}; if (!(rest instanceof Object)) throw 1;` traps in
`builtins:unmodelled:%Object%`. Without the Symbol line it passes: only a program that holds Symbols looks up
`C[@@hasInstance]` (§13.10.2) at run time.

Cause: the realm models a constructor's string keys only in part (`identityOnly`), so a miss on its storage is
"unknown" and aborts. The catalog lists a constructor's **symbol** keys whole, though (`modelled()` says so: they are
the `@@species` accessors), so a missing Symbol is a real miss and the walk goes on to %Function.prototype%. The kernel
used that only for `%TypedArray%[@@hasInstance]`, as a hand-written special case. `Object[Symbol()]`,
`Object[Symbol.hasInstance]` and `[] instanceof Array` stop at the same place.

## Implementation Plan

- `symbol-realm-bodies.ts`: `symbolStorageIsComplete` (main renamed it in PR 8347) stays the one answer to "is this Symbol
  known to be missing": as before for a program Symbol on a partial prototype, and for any Symbol on a function (a
  realm holds a species accessor wherever the program can name `Symbol.species`, `heldSymbolKeyedValues`).
- Its two callers (the own-property find, and `js.object.key-path-unresolved`) ask it unchanged.
- `native-builtin-functions.ts`: the %TypedArray%[@@hasInstance] special case goes.
- Review, 2026-12-22. A constructor that can now get an own `@@toStringTag` needs it read: `functionTag`
  (`dynamic-object-tag.ts`) shares the live read TypedArrays had (`liveTag`), and its generator-function abort goes.
- Review, 2026-12-22. `js.object.set` looked the key up on the function's bag, which hid whose key it is, and
  `abortUnknownOwnMiss` skipped the rule where its other lists were empty: a write ended in a bare trap. `findInStorage`
  takes the storage's owner, and the shortcut goes.
- Code-quality criterion: no per-constructor list and no second predicate; one special case fewer than before.

## Acceptance criteria

- The programs above agree with node, with Object, Array, Error and a user class on the right.
- `delete C[Symbol.species]` answers as node; a program-installed `@@hasInstance` keeps its named refusal.
- No lost pass in a 300-file sample of related passing files.

## Result

2026-12-21, base main `def3469abf`, `prepared-census.mts --harness real`. The 43 files whose official row (main
`16b7a835`) stopped at a built-in constructor's identity-only abort: 0 → 6 pass (the `Symbol.species` files of Array,
ArrayBuffer, Map, Promise, Set and Promise's property check). The same six pass with Session B's open #8364, which proves
deleted Symbols one by one; this rule covers them and every other Symbol. The other 37 stop on a **string** key
the catalog does not model (`Uint8Array.fromHex`, `Number.isSafeInteger`, `String.fromCodePoint`), a different gap.

Not covered: the miss is known on the constructor only. `Object[s]` with `var s = Symbol()`, `s in Object`, `Map[Symbol.for("x")]` and `C[Symbol.hasInstance]` still abort, one step
later, at Function.prototype, whose own `@@hasInstance` property the realm does not hold.

Lost passes: 0 of 320 related passing files (census: 313 pass, 7 negative tests skipped). The official runner
(`TEST262_COMPILER_PATH=ir`, standalone) on the 43 files plus 64 of the passing ones: 70 pass, 37 fail; the same six
gained, none lost.

Object.prototype.toString of a function reads its live @@toStringTag, a getter and an inherited one included, in every
program that holds Symbols; a write of a Symbol key on a constructor takes effect, and so
does a plain write of `Symbol.toStringTag` on %Function.prototype%.

**Size.** 40 of 48 sampled programs without a Symbol change by -4 to +24 bytes (review, 2026-12-22). Causes:
`abortUnknownOwnMiss` lost its early return; the clause for functions in `symbolStorageIsComplete` is written without a
Symbol too; `js.object.set` passes the storage's owner; the removed %TypedArray% case, which only shrinks. Not gated: a
"program has Symbols" flag would pass from `native-realm.ts` through the kernel's dependencies and its operands to three
places in two body modules.

**With PR 8364 (#8288) on main, 2026-12-22.** Its proof for a deleted `Symbol.species` of a constructor is one case of the
rule here, so the merge keeps that proof for the objects only and its test passes unchanged. The six files count for main
now, not for this change.

**With PR 8367 (#8291) on main, 2026-12-22.** It reads a collection's and a buffer's tag live as well. The merge gives its
rule the shared `liveTag`, in place of a second copy of the same read.
