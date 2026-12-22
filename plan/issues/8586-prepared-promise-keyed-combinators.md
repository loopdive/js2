---
id: 8586
title: "Prepared IR path: Promise.withResolvers, Promise.allKeyed and Promise.allSettledKeyed"
status: done
completed: 2026-12-22
assignee: "ttraenkler/ir-promise-statics"
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8091, 8096, 8420, 8333]
# 2026-12-22: the catalog holds every realm row; what grows is the list of the five ids whose selectors are appended.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8586 — the remaining Promise statics

## Problem

`Promise.withResolvers` (ES2024, §27.2.4.9) has a catalog row without an algorithm. `Promise.allKeyed` and
`Promise.allSettledKeyed` (the await-dictionary proposal) have no row at all.

## Implementation Plan

### Measurement

`TEST262_COMPILER_PATH=ir`, standalone, main `e5731fa4c2`, 2026-12-22: 194 of the 729 files of `test/built-ins/Promise`
do not pass. `allKeyed` 45, `allSettledKeyed` 44, `any` 23, `prototype` 15, `race` 15, `allSettled` 12, `all` 12, `try`
12, `withResolvers` 6, other 10. The keyed files count: `classifyTestScope` holds no entry for `await-dictionary`, so the
runner reports them as standard.

### Target structure

- `src/ir/program/dynamic-promise-statics.ts`: the combinators' differences become one table (`COMBINATORS`): what a
  combinator visits, the two arguments of `then`, and the collection its values go to. The name comparisons inside the
  shared shape go away. A collection is an Array by index or an object without a prototype by property key; the element
  records and element functions are the same for both. `withResolvers` stands beside `reject`.
- `src/ir/program/dynamic-own-properties.ts`: the visit of an object's own enumerable properties, with the signature of
  `forEachIterated`, so the shared shape takes either.
- The five new ids are appended to the realm's selectors, so no earlier selector moves.

### Quality criterion

One combinator, one element record and one element function for all six; no arm copied for the keyed ones.

