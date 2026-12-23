---
id: 8318
title: "Keep generator-local capture cells with their closure in a single state"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8123, 8125, 8190]
assignee: "ttraenkler/codex"
---

# Generator-local cells in a straight-line state

At 24f9738263c0 the standalone IR refuses 18 ES2015 generator cases because
a reference cell does not fit the scalar frame. A body variable captured by
a closure can live entirely in the helper that creates that closure. The closure
retains the original cell after the helper returns.

## Implementation Plan

Extend closureRegions in src/ir/async/async-linear-prepare.ts. Share its counts
of all readers and its ordered helper construction. Avoid a second region walk,
a new frame representation or changes to async functions. Permit a final cell
store with no result when all intermediate readers are within the region.
Check that cells read after suspension are still refused, and compare scope,
identity, writes and generator initialization with Node. Compare ES2015 target
files and ES5 and ES2015 controls against the same main revision.

## Validation

Compared main 24f9738263c0 with this change on Test262 b363f29d3c43
in standalone IR mode. Of 18 ES2015 targets, 16 now pass with verified
IR execution (nine compilation errors and seven runtime failures resolved).
The remaining two object literal generator methods still fail at member
dispatch. All 90 ES2015 and 36 ES5 controls remained passing.

All 16 focused tests passed, including independent mutable closures,
hoisting, a void call before a plan constant and refusal across suspension.
Typecheck, Biome, budgets and preservation passed. The existing two
unresolved dynamic imports still prevent strict graph certification.
