---
id: 9288
title: "Prepared path: branches share what is known of the locals instead of copying it"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir, backend
goal: ir-full-coverage
parent: 8538
depends_on: [9187]
related: [8538, 8960, 8981]
---

# #9288: the facts about locals at a branch

## Problem

`carryLocalReferenceFacts` follows what each path knows of the reference locals. It copied two Maps, of all locals and of all
proofs, for each `if`, `br` and `br_if`. A function of a large program has thousands of locals and tens of thousands of
branches: Octane's regexp spent more than half of its compile time in these copies.

## Implementation Plan

- `src/backend/wasmgc/program/forking-map.ts`: `ForkingMap`, a map from integers with shared nodes (32 branches per level).
  A fork is two objects. A join passes over every node that both ways still share.
- `local-reference-facts.ts`: `State.locals` and `State.proofs` become such maps, a value gets an id as its key. The flags of
  #9187 for a state that its caller gives up (`owned`) go, since a fork costs nothing to speak of.
- Nothing else in the pass changes.

Acceptance: the same modules for the proving programs. Quality: the map knows nothing of facts, the pass nothing of nodes, and
the pass has one way to split a state.

## Result

2026-12-25, Node 22, 4 cores, against #9187 (compile time, one run each):

| Program | Before | After | Module |
| --- | ---: | ---: | --- |
| Octane regexp | 348 s | 166 s | same bytes |

The first version, before the review, also compiled box2d (157 s to 134 s) and richards to the same bytes. The 805 proving
programs keep their bytes.

One rule changes. What only one of two ways has proved of a value is dropped at a join, and what held from the start of the
value counts. Before, both were compared, and two different types gave no type at all. With that rule put into the old pass,
9,298 random modules (3 functions each) come out the same from both. Without it 14 % differ: 939 with fewer type tests, 164
with more, because a type kept longer can differ from another one at a later join.

## Review

By an agent with fresh context. Fixed:

- The first version kept proofs of dead values, and a block with 8,000 arms took 11 s in place of 0.1 s. It takes 0.1 s now.
- A join could hand back a node that one of its inputs still wrote in place. The pass never writes such an input, but the test
  of the map now has trees of different heights, which show it.
- The ids of the values start again for each function.
