---
id: 7976
title: "Split the native realm catalog: one module per family's rows"
status: ready
created: 2026-12-13
updated: 2026-12-13
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [7934, 7932, 7732]
---

# #7976 — Split the native realm catalog by family

## Problem

`src/runtime/contracts/native-realm-catalog.ts` holds every realm family's ids, method lists and row builders in one
file. Measured 2026-12-13 on main b16a47f5c plus #7932: 1,473 lines. The Symbol family (#7934) brought it to 1,530,
over the 1,500-line budget, with a `loc-budget-allow:` grant in #7934's issue file. Every lane that adds a realm
family edits this file, so it grows with each one and each pair of lanes conflicts in it (#7934 and #7932 did, in two
hunks).

## Implementation Plan

Target structure:

- `src/runtime/contracts/native-realm-catalog.ts` keeps the row types, the property and callable builders (`data`,
  `reference`, `accessor`, `callable`, `members`, `methodProperties`, `familyPrototype`, `toStringTag`), the root
  rows and `catalog()`.
- One sibling module per family under `src/runtime/contracts/native-realm-catalog/` (`date.ts`, `regexp.ts`,
  `buffer.ts`, `family-primitives.ts` for BigInt and Symbol, `error.ts`, `wrapper.ts`, `plain-objects.ts`): the
  family's exported ids and method lists and its row function, importing the builders.
- Importers keep importing from `native-realm-catalog.ts`, which re-exports the family modules' names, so no other
  file changes.

Reuse and duplicates: nothing new is written; `familyPrimitiveRows` (#7934) already serves BigInt and Symbol.

Acceptance:

- The catalog's rows are unchanged: `tests/issue-3518-native-realm-requirements.test.ts` passes without an edit, and
  a compile of a program per family is byte-identical before and after.
- Code quality: no module over 500 lines; the grant in #7934's issue file is not needed any more (the gate passes
  without it); a new `scripts/compiler-boundaries.json` row per new file.
