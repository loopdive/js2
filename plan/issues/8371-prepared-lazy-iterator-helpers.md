---
id: 8371
title: "Prepared IR path: the lazy iterator helpers (map, filter, take, drop, flatMap) and Iterator.from"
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
depends_on: [8358]
related: [8121, 8358]
# 2026-12-21: the two prototypes' rows, brands and ids belong to the one realm catalog; their tables live in
# iterator-objects.ts and iterator-members.ts.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8371 — lazy iterator helpers and Iterator.from

## Problem

After #8358 the realm has %Iterator% and the helpers that consume their iterator at once. `map`, `filter`, `take`, `drop`,
`flatMap` and `Iterator.from` still have rows without an algorithm, so a call is the run-time abort. The ES2025 list
(675 files, main `def3469abf`, `prepared-census.mts --harness real`, 2026-12-21) holds 184 files under those five helpers
and 19 under `Iterator/from`; 29 of these 203 pass with #8358, none of which calls one of the six.

## Implementation Plan

1. **Objects** (`iterator-objects.ts`, `native-realm-catalog.ts`): %IteratorHelperPrototype% and
   %WrapForValidIteratorPrototype%, each with `next` and `return`, made by one contract each. They reuse the iterator
   carrier `$RealmIterator` and its field contracts: the object slot holds the state, the index slot the count (the values
   seen, or `take`'s and `drop`'s remaining), the kind slot the helper.
2. **State** (`src/ir/program/dynamic-lazy-iterators.ts`): an argument vector « iterator, next, callback, inner » in the
   object slot; `null` there is completed and `undefined` executing, whose resumption is the TypeError. `inner` is
   `undefined` before the first value, `null` between inner iterators, else flatMap's inner record.
3. **`next`** is one loop over the underlying iterator with one arm per helper the program names; **`return`** closes the
   inner iterator, then the underlying one. Both are rungs without a name, so only the realm's built-in caller holds
   their body and nested helpers recurse at run time instead of being written into every protocol step.
4. **GetIteratorFlattenable**, Iterator.from and its wrapper (`dynamic-iterator-from.ts`) ask the existing `iteratorMethodOf` for the record; no second `@@iterator` lookup.
5. The receiver, callback and close steps are #8358's (`dynamic-iterator-helper-calls.ts`), shared, not repeated.

**Code quality.** Two new IR modules and the shared start of every helper (`dynamic-iterator-helper-calls.ts`), no copy of the protocol, of the brand check or of the callback check.

## Acceptance criteria

- Laziness, closing order, re-entrancy, limits and flattening agree with node.
- No pass lost on at least 300 related files.

## Result

2026-12-22, on this branch over #8358's `13c5c9e9e5`:

| Measurement | Before | After |
|---|---|---|
| 393 files (`built-ins/Iterator`, `Object/prototype/toString`), `prepared-census.mts --harness real` | 135 pass | 222 pass, 116 fail, 55 compile errors |
| The same files and 60 passing ones, official runner (IR, standalone) | 195 of 453 | 281 of 453, 116 fail, 55 compile errors, 1 compile timeout |
| 330 related passing files, census | 279 pass, 51 skipped | the same, 0 lost |

The timeout (`map/returned-iterator-yields-mapper-return-values.js`) passes in the census; the machine was overloaded.

**What still stops the others.** 96 files pass once a class without a constructor keeps its base class (#8311, measured
with its change added at an earlier commit). The rest: 20 a dynamic value stored in a typed local, 15 a class inside a function (#7842), 10 a
`__proto__` key in an object literal, 4 `class extends Error` (#8167), 4 a free `toString`, and an object literal as an arm
of `? :` inside a function, which has no box: `function f(c) { return c ? { v: 1 } : { w: 2 }; }`.

**Size.** The harness program of an `Iterator.from` test grows from 427,502 to 466,208 bytes.

**Limit.** `take` and `drop` refuse a finite limit above 2^53 - 1 with a RangeError, as the current specification asks; node 25 accepts it.
