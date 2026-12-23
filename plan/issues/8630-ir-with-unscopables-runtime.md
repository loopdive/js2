---
id: 8630
title: "Prepared IR path: `with` reads @@unscopables at run time instead of refusing the 16 Array.prototype names"
status: backlog
assignee: ttraenkler/claude
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
related: [8589, 8239]
---

# #8630 — `with` reads @@unscopables at run time instead of refusing the 16 Array.prototype names

## Problem

Since #8589 the realm holds `Array.prototype[@@unscopables]` wherever a program reads the key, and a `with` object
environment honours an object's @@unscopables at run time (a program that patches `Array.prototype[@@unscopables]`
answers like node). The static refusal in `src/shared/var-declaration-lists.ts` (`preparedWithBindingName`, over
`ARRAY_UNSCOPABLES`) still refuses every one of the 16 names in a `with` body, so `with ([]) { keys; }` stays refused
although the realm could answer it.

Found by the adversarial review of #8589 (finding 9; probes `w3.js` refused, `u1`–`u3` pass).

## Implementation Plan

To be measured on current main before work starts (census of the `with` files that name one of the 16 names).

- Hold `%Array.prototype[@@unscopables]%` (and its owner) in every program that has a `with` statement, so the
  object environment's HasBinding reads it.
- Drop `preparedWithBindingName` and its `UNSCOPABLE_NAMES` set; `ARRAY_UNSCOPABLES` then has the catalog as its
  only reader, and may move into the catalog.
- Acceptance: the measured files pass, the ES5 guard shows no pass→not-pass, and no second unscopables name list
  remains.
