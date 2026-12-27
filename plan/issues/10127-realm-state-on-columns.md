---
id: 10127
title: "The state of the realm is carried over Wasm code in columns"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10101]
related: [9375, 9963, 10007, 10061, 10101]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10127 — The state of the realm is carried over Wasm code in columns

Ninth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

`carryRealmState` drops tests of "has the realm started" where the answer is known. It takes instruction objects, so
the program goes into columns only after it. It knows its allocations by object identity (two `WeakMap`s), which no row
and no other thread can have. Its test for receiver views asks a map that nothing fills.

## Implementation Plan

- The program goes into columns before this step. The walk reads names and words of rows. A list that changes becomes a
  new list (`PackedCode.add`), so that functions which share the old one keep it.
- What was known by identity becomes data: `record.new` has a field `factory` that names the realm, the types and the
  ordinary constructor. No row holds it, and the GC form drops it.
- The dead test for receiver views goes.
- One concern per file: `realm-protocol.ts` (how the state may change), `realm-factories.ts` (which types show that the
  realm is there), `realm-state.ts` (the walk over the program).
- Acceptance: same bytes in both backends, no slower. Quality: no function that mixes finding the entries, proving the
  types and rewriting, as `carryRealmState` did in 190 lines.

## Result (2026-12-27)

Same bytes for Acorn. 6,000 random modules, half of them with a receiver view, give the same instructions as the old
step. Acorn, Node 24, on a busy machine: the step takes 499 ms, the old one took 496 and 613 ms.
