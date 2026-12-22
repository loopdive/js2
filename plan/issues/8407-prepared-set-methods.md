---
id: 8407
title: "Prepared IR path: the ES2025 Set methods (union, intersection, difference, symmetricDifference, isSubsetOf, isSupersetOf, isDisjointFrom)"
status: in-progress
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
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
4. **Reach.** A Set passed as the argument answers `has` and `keys` as values, so a program that names one of the seven
   holds those built-ins and the collection iterators (`source-plain-objects.ts`).

**Code quality.** One module per concern, no method with a loop of its own, one GetSetRecord.

## Acceptance criteria

- Results, key order, the order of the argument's reads and the closing of its iterator agree with node.
- No pass lost on at least 300 related files.
