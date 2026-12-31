---
id: 9702
title: "Getters and setters that `Object.defineProperty` makes run as direct calls"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9512, 9589, 9690, 9045, 8948]
assignee: "ttraenkler/claude-octane"
---

# Getters and setters that `Object.defineProperty` makes run as direct calls

## Problem

#9512 and #9589 run the getters and setters of classes as direct calls. Those that `Object.defineProperty` puts on a prototype were
left out: the constructor made no struct, every field of its instances was searched, and each read or store of the property went
through the generic call. In box2d these are the numbers of contact points (`b2ContactID.key`, `Features.referenceEdge` …). Their
values also reached the arrays, which stayed unproven.

## Implementation Plan

1. `objects.ts`: a definition of a property has a moment (`definesItself`), by which it has run for certain. That of a class member
   comes before everything, and one that the code may leave out comes after the file.
2. `sealed-layouts.ts` `accessorsAbove` asks whether the definition ran before the first instance. That replaces the question whether
   the accessor belongs to the class of the prototype (`isMemberOf`).
3. `built-ins/objects-and-functions.ts`: `Object.defineProperty` gives that moment where the start-up code runs the call for certain
   (`isRunByStartUp`, which plain stores ask as well), the target is one object, and the descriptor has nothing but accessors.
4. `built-ins.ts`: `Object.defineProperty` of a name that the file spells, on an ordinary object, no longer counts as a use that can do
   anything to the object.

Code quality: one notion of when a definition holds, for classes and for `Object.defineProperty`; no second call path.

## Result

box2d 27.9 -> 16.1 ms per run on main of 2026-12-31, in the row of steps of [9658](9658-names-of-one-run.md), which has the figures of
the whole.

Checks: `tests/issue-9702-direct-accessors.test.ts`.
