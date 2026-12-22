---
id: 8491
title: "Prepared IR path: a generator declared inside a function"
status: done
assignee: ttraenkler/session-e
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8123, 8348, 8386, 8415]
---

# #8491 — a generator declared inside a function

## Problem

`function f() { function* h() { yield 3; } return h().next().value; }` aborts at the call of `f` on the Prepared path:
"nested func must have a return type annotation". The all-dynamic function contract admits a generator expression
(#8123) and a generator method (#8124), but no generator declaration, so the declaration fell to the typed path of
nested functions, which needs annotations.

Found with #8415: four of its files declare their input generator inside the async test function.

## Implementation Plan

A declaration inside a function already is a function value made at the entry of its function or block (#7354 L0c), and
lowering its closure already builds a generator's (#8123). Only the contract's rule keeps it out
(`allDynamicClosure`, `source-dynamic-contracts.ts`): the rule becomes "every generator but a top-level declaration",
which is a unit of its own. No new lowering.

**Quality criterion:** one changed condition, no second path.

**Correctness criterion:** the test file agrees with node; the test262 files that declare a generator inside a function
gain and none is lost.

## Result

2026-12-22, on main `b8631823f1`: the test file agrees with node (3 tests). Of the 34 test262 files outside `staging` that declare a
generator in an indented place, none changes its verdict on main alone: the ones this unblocks declare theirs in an
async function, whose Prepared support is not on main yet (#8330, #8333, #8386).

`tests/issue-8123-ir-dstr-generators.test.ts` and `tests/issue-8125-ir-generator-control-flow.test.ts` have one failing test each,
on main without this change too: they pin a closure's number that has moved.

Left: a top-level block's generator declaration stays refused by name (`annexb-block-function-values.ts`), and a generator that
captures a cell waits for #8348.
