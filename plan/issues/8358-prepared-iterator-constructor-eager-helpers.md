---
id: 8358
title: "Prepared IR path: %Iterator% and the eager iterator helpers (every, find, forEach, reduce, some, toArray)"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8119, 8121, 8209]
---

# #8358 — %Iterator% and the helpers that consume an iterator

## Problem

ES2025 is the largest untouched edition on the Prepared path. Census of its 675 rows outside dynamic import, source
phase and deferred import (`prepared-census.mts --harness real`, main def3469abf, 2026-12-21): **0 pass**, 479 fail,
182 compile errors, 3 threw, 11 negative (skipped).

The largest cause is one accessor: 244 rows stop in `builtins:callVector() ← source-objects:js.object.get`. The harness
gives every test that names `Iterator` a shim that reads `%IteratorPrototype%.constructor`; the realm lists that accessor
(#8121) but its getter has no algorithm. Behind it, and in 160 more rows, stands "call through a value of a built-in the
realm cannot call": the iterator helpers (and the Set methods, not part of this issue) have rows but no algorithm.

## Implementation Plan

1. **%Iterator%** (`native-realm-catalog.ts`): its row (length 0, `prototype` {!w, !e, !c}, `from`), held with
   %IteratorPrototype% by every iterator family; `from` where a key of the program reaches it. No global names it yet:
   the program reaches it through `%IteratorPrototype%.constructor`, as the shim does.
2. **The two getters** of %IteratorPrototype% (§27.1.4.1.1, §27.1.4.14.1): one resource,
   `backend/wasmgc/resources/native-realm-iterator-accessors.ts`, in `native-realm-species.ts`' shape, supplying the
   kernel's `algorithms`. `Object.prototype.toString` of an heir then answers "[object Iterator]" and the symbol walk's
   exception for `@@toStringTag` goes away. The setters stay unmodelled (a call is the run-time abort, as today).
3. **The eager helpers** (§27.1.4): `src/ir/program/dynamic-iterator-helpers.ts`, one table of algorithms over the
   existing protocol (`dynamic-iterator-protocol.ts`: `selfIterator` is GetIteratorDirect, `forEachIteratorValue` the loop
   whose throwing step closes the iterator, `closeIterator`). Shared steps are written once: `this` must be an Object,
   an argument that is not callable closes the iterator and throws, then GetIteratorDirect. `every`, `find` and `some`
   are one search parameterised by the answer that stops it. The loop gains an early stop.
4. Rungs: one list in `heldBuiltinRungs`, gated by `reachesIteratorPrototype` and the names the source reads.

**Reuse / removed duplication:** no second iterator loop, no second close. **Not in scope:** the lazy helpers and
`Iterator.from` (next issue, on this one), the global binding `Iterator`, Set methods.

**Acceptance.** Correctness: the ES2025 list gains the eager helpers' rows, no pass lost on at least 300 related files.
Quality: every new file has one concern; no helper repeats the receiver check, the callable check or the loop.

## Result

Measured 2026-12-21 at `46bd366c71` (base main `def3469abf`), `prepared-census.mts --harness real`. The 393 files under
`built-ins/Iterator` plus `built-ins/Object/prototype/toString`: 0 → 135 pass, 203 fail, 55 compile errors. By helper:
every 19/33, find 18/32, some 19/33, reduce 18/30, forEach 16/27, toArray 9/18. 331 related passing files: 300 pass, 31
negative tests skipped, 0 lost. The official runner (`TEST262_COMPILER_PATH=ir`, standalone) on the 393 files plus 60 of
the passing ones agrees on every file: 195 of 453 pass.

What stops the rest: the lazy helpers and `Iterator.from` (#8371); a class whose heritage is lost at an initializer chunk
boundary (#8311, open as PR 8380): with that change added, 52 of the 203 failing files pass too; 20 "a dynamic value flows
into any"; 12 anonymous classes in a function; 10 `__proto__` keys in object literals.

Object.prototype.toString of an heir of %IteratorPrototype% still ends at the named abort in a program that also names
`Symbol.toStringTag`, as before.

## Review, 2026-12-22

- `ITERATOR_PROTOTYPE_ACCESSOR_IDS` had moved from getter and setter per property to all getters first, which swapped two
  of main's intrinsic selectors. Restored; main's 522 selectors are a prefix of this branch's again.
- `reachesIteratorPrototype`: the helpers and the two getters are callable built-ins only where the source may hold an
  iterator object (a generator, `keys` / `values` / `entries`, `Symbol.iterator`). `new Set([1, 2]).forEach(f)` held
  Iterator.prototype.forEach by its name alone: 90,567 → 93,656 bytes before, 91,345 now.
- **Size.** What remains is 788 to 940 bytes in each program that holds an iterator family, for %Iterator% and the two
  getters: Set for-of 86,643 → 87,425, Map for-of 88,603 → 89,383, generator for-of 61,356 → 62,254. An array for-of
  holds none of them.
- The loop owns its stop flag (`forEachIteratorValue`'s `stop`) and the close after it.
- **Gaps:** %Iterator% is not yet callable or constructible and has no global name (#8397); a callable Proxy as a callback
  or as `next` is a TypeError, as for Array's callbacks on main (#8398).
