---
id: 8530
title: "Do not create objects that never leave their function"
status: backlog
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: objects
es_edition: multi
goal: performance
parent: 8529
related: [747, 1587, 8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Project lead, 2026-12-22: save memory where the lifetime is proven, part 1"
---

# #8530 — Do not create objects that never leave their function

## Problem

An object that provably never leaves its function needs no memory: its fields can be local variables. The IR has an analysis
for that (`src/ir/analysis/escape.ts`, #747, built on `ownership.ts`), but nothing uses its answer, and it is off.

## Measure first

On the state after #8536 and #8537, which remove many allocations. For each program in `benchmarks/suites` and for Acorn:

- allocations and bytes in one run, per type and per place in the source;
- the share whose object never leaves its function, by the existing analysis, and by the most it could ever prove (counted
  at run time: the object is unreachable when the function returns).

**If the share is small, nothing is built.** Then this issue records the numbers and the reason.

## Implementation Plan

1. **Extend the analysis that exists**, no second one next to it. Known gaps to check: arguments of calls count as leaving
   (`opaque`), so functions called directly need a summary of what they do with each parameter.
2. **Replace the fields by locals** in a pass on the IR, before the choice of the backend, so both gain. Only for objects whose
   every use is a read or write of a known field. A use that needs the object itself keeps it: a comparison of identity, a
   dynamic key, `delete`, `in`, a prototype other than the known one, a getter or setter.
3. **After callbacks are put in place** (#8537): then closures, their variables and the argument lists no longer leave.
4. **Not across a suspension**: in generators and async functions locals live in the frame. There the object stays.

### Acceptance

- Time and memory before and after in turns, on both backends; no benchmark slower.
- A test for each way an object can leave: return, throw, closure, field of another object, array, global, argument,
  generator frame, getter, `this`. With one check of the analysis removed, at least one of them fails.
- Acorn 23/23 and 2/2, random programs agree with JavaScript.
- Quality: one analysis, one pass; neither knows the backend.
