---
id: 8407
title: "Prepared IR path: the ES2025 Set methods (union, intersection, difference, symmetricDifference, isSubsetOf, isSupersetOf, isDisjointFrom)"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8358]
related: [7933, 8126, 8358]
---

# #8407 — the Set methods

## Problem

The catalog lists the seven methods on Set.prototype, but none has an algorithm, so a call is the run-time abort. The
ES2025 list (675 files, main `def3469abf`, `prepared-census.mts --harness real`, 2026-12-21) holds 151 files under
`built-ins/Set/prototype` for them; 0 pass.

## Implementation Plan

1. **`src/ir/program/dynamic-set-algebra.ts`**, all seven in one table over two loops: the receiver's live entries, asking
   the argument's `has`, and the argument's `keys()`, asking the receiver's storage. Each method names which loop the
   size comparison picks and what a key does; the three predicates stop at the first deciding key. GetSetRecord
   (§24.2.1.2) is one function: size, `has`, `keys`, in this order.
2. **Storage steps shared, not copied.** `canonicalKey`, the entry lookup and the walk over the live entries move from
   `dynamic-collections.ts` to `dynamic-collection-entries.ts`, which both modules use.
3. **The argument's loop** is `forEachIteratorValue` with #8358's `stop`, which closes the iterator of a predicate that
   ends early. No new runtime contract: a new Set is `create-collection`, the receiver's size its native getter.
   `difference` walks the answer, its copy of the receiver's entries (§24.2.4.5: "Let e be resultSetData[index]"), so a
   `has` that changes the receiver does not change what is asked. The other methods walk the live receiver.
4. **Reach.** A Set passed as the argument answers `has` and `keys` as values, so a program that names one of the seven
   holds those built-ins and the collection iterators (`source-plain-objects.ts`).

**Code quality.** One module per concern, no method with a loop of its own, one GetSetRecord.

## Acceptance criteria

- Results, key order, the order of the argument's reads and the closing of its iterator agree with node.
- No pass lost on at least 300 related files.

## Result

2026-12-22, over #8358:

| Measurement | Before | After |
|---|---|---|
| The 151 files, `prepared-census.mts --harness real` | 0 pass | 56 pass, 7 fail, 88 compile errors |
| These and 60 passing collection files, official runner (IR, standalone) | 60 of 211 | 116 of 211 |
| 574 passing Map, Set, WeakMap and WeakSet files, census | 574 | 574, 0 lost |

With PRs 8339, 8374 and 8397 and #8413 added in a scratch copy, 122 of 151 pass. The other 29: 8 `class extends Set`
(#8167), 7 a class with a rest parameter, 7 a BigInt `size` (ToNumber of a BigInt), 4 an unannotated rest parameter, 3 a
Boolean result of a Set method in a top-level `const`.

A program that names none of the seven keeps its bytes.

2026-12-23, merged with #8358 at 8932d38362, which holds main: of all 186 files in the seven directories (`--harness
real`) 108 pass, 71 are compile errors, 7 fail. The other 78: 64 an array literal with a spread element, 7 a BigInt
`size`, 7 a `super` reference in a class that extends Set (#8167). Every eighth of the other 627 Map, Set, WeakMap and
WeakSet files: 76 of 79 pass; the other three need `Map.groupBy` (2) and `WeakRef` (1).

`forEach` checks its callback as #8358's `getOrInsertComputed` does (`requireCallback`) and walks the entries as the Set
methods do (`forEachEntry`).
