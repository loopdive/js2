---
id: 8655
title: "Emit a loop bounded by the length of a proven number vector once, not twice"
status: ready
sprint: Backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: easy
task_type: performance
area: ir
language_feature: loops
goal: performance
related: [3760, 8369, 8382, 8394]
---

# Emit a loop bounded by the length of a proven number vector once, not twice

## Problem

`for (let i = 0; i < d.length; i++)` gets two copies behind a check of `d.length <= 2^30` (#3760), because an ordinary array
may claim any `length`. A number vector of #8369 cannot: a program that stores into its `length` gets no vector, so the
length is at most the number of elements in memory, far below 2^30.

Both copies are right and equally fast, since #8382 stores the counter as an i32 in the general one too. Only the code is
larger. With #8394 both copies are also unrolled: `for (i < d.length) for (k < 9) s += b[k] * d[i]` has eight loops
where four are enough.

## Plan

`kindOfName` in `src/ir/control-flow/checked-counter-loop.ts` says `"numbers"` for every array of numbers. A proven number
vector needs an answer of its own, which `counterCheckOf` treats like a string: its `length` is small enough without a
check.

## Acceptance

- The loop above is emitted once on the Prepared path, with an i32 counter.
- An array whose `length` the program sets keeps the check.
- `IN_TWO_COPIES` in `tests/issue-8394-unroll-and-jam.test.ts` is empty and gone.
