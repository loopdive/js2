---
id: 8677
title: "Test row of #8139 expects an abort where yield* of a Number throws a TypeError now"
status: done
assignee: ttraenkler/session-m
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: test
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8139]
---

# #8677 — yield* of a Number throws a TypeError

`tests/issue-8139-ir-generator-yield-star.test.ts` fails on main `1d40c418b2` in one row: it expects the run-time abort
"iteration over a number" for `function* g() { yield* 1; }`. Main answers correctly now, so the row is stale.

GetIterator (§7.4.3) reads `@@iterator` of the Number, finds none on `Number.prototype` or `Object.prototype`, and throws
a TypeError. node: `TypeError: number 1 is not iterable`.

## Implementation Plan

Tests only: the row compares the program with node, as its neighbours do, and asserts the TypeError.

**Acceptance:** every row of the file passes on main.
