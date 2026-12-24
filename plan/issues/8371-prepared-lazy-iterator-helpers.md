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

**Size.** Harness programs, before the review fixes and after: `from/result-proto.js` 426,807 to 417,578 bytes,
`prototype/map/callable.js` 214,408 to 213,972, `prototype/reduce/callable.js` (no lazy helper) 222,431 to 204,038, its
size before this issue.

**Review fixes (2026-12-22).**

- `return` wrote flatMap's inner record as the helper's state while it closed its iterators, so a re-entry read that
  record as the helper's own and pulled or closed twice. The state is now `undefined` (executing), as in `next`, and
  the re-entry is the TypeError of GeneratorValidate (§27.5.3.2).
- A lazy helper and Iterator.from are written once, in the built-in caller, not at each site of their name; and a
  member read brings them only where it may read an iterator's property: not where the checker finds the member declared
  by another type (`Array.from`, an Array's `map`, a property of the program's). Where such a value is an iterator all the
  same (`var a = [1]; a = g(); a.map(f)`), the call is the run-time abort, never a silent miss.

Programs that use no iterator helper, each `function* g() { yield 1; yield 2; } var s = 0; for (var x of g()) s += x;` with
the addition named. Bytes and compile time, one run each on a loaded machine:

| Addition | #8358 (parent) | Before the fix | After |
|---|---|---|---|
| `[1, 2].map(f)` | 77,031, 1.7 s | 97,433, 1.7 s | 77,031, 1.2 s |
| `Array.from(g())` | 92,217, 2.5 s | 166,836, 3.4 s | 92,217, 1.6 s |
| an own property `{ from: 3 }`, read | 64,144, 2.0 s | 167,026, 3.2 s | 64,144, 0.9 s |
| 8 `Array.from(a)` | 200,509, 9.1 s | 572,053, 15.8 s | 200,509, 4.7 s |
| `Array.from` of a Map, a Set and a Uint8Array, in two functions | 761,183, 44.9 s | V8 refused to compile it (over half its code space) | 761,183, 22.8 s |

The caller alone does not bring them down (8 `Array.from`: 548,720), since the family itself adds iterator kinds to
every iteration; the member test does. The caller still pays where a program has both: three `Array.from`, `[1].map(f)`
and `g().map(f)` take 192,664 bytes instead of 289,487.

## Merged with main (2026-12-24)

Main got a lazy iterator object of its own with `Iterator.concat` (#8361). The helpers are now kinds of that object, so what
points 2, 3 and "Code quality" say about the state and the modules is replaced by:

- **State:** « inner, source ». `source` is « iterator, next, callback » for a helper; `inner` is `undefined` before the
  first `next`, which `return` needs, and `null` between inner iterators.
- **Modules:** `dynamic-lazy-helpers.ts` holds the five helpers and their steps, `dynamic-lazy-iterators.ts` (main's) `next`
  and `return` of every kind, `dynamic-iterator-from.ts` Iterator.from, `dynamic-iterator-helper-calls.ts` what eager and lazy
  helpers start with.
- A program's `next` and `return` hold only the kinds it names.

**Measured** on main `b71167afa4`, official runner (IR, standalone), 306 files of `built-ins/Iterator` (the five helpers,
`from`, `concat`, `reduce`, `toArray` and the constructor's own): 126 pass on main, **290** here, none lost.

**Size** against that main: Array and untyped `map` calls in a program without an iterator keep their bytes. Beside a generator,
an untyped `x.map(f)` grows by 19 % (73,550 to 87,762): it may be the generator's. More iteration sites cost more (Array.from of
a Map, a Set and a Uint8Array with an untyped `x.map`: 296 KB to 494 KB), where `from` or `flatMap` is named too.

**Run-time aborts that remain** (main aborts there too): a helper reached by a key computed at run time, by `Reflect.get` or
from a descriptor; `flatMap` and Iterator.from over a Proxy.

**Limit.** `take` and `drop` refuse a finite limit above 2^53 - 1 with a RangeError, as the current specification asks; node 25 accepts it.
