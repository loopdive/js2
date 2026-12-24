---
id: 8943
title: "Object flow: each start-up call of a helper gets its own copy, and what start-up code has replaced is gone"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8839, 8869, 8940, 8942]
assignee: "ttraenkler/claude-octane"
---

# Start-up helpers keep the constructors apart

## Problem

Programs build their constructors with helpers: deltablue's `inheritsFrom`, raytrace's `Class.create`. The flow merged all
calls of such a helper, so every constructor inherited from every other one.

## Implementation Plan

- `copies.ts`: a call that runs at most once (at the top of the file, or in such a copy, outside of loops) analyses the
  function it calls as a copy of its own. No recursion; repeated copies cost at most as much code as the file has.
- `start-order.ts`: when start-up code runs, as the path of calls. A read takes a store as gone only when a later store
  is certain to have replaced it before.
- `property.ts`, `cell.ts`: what the stores of a property leave there at a time; split out of `objects.ts`.
- By shape of the code, never by the name of a helper.
- **Quality criterion:** no second evaluation of an expression; no module above 400 lines.

## Result (2026-12-24, on main 685d94bc61)

- deltablue: each of the 11 constructors has its own prototype chain. raytrace: `Class.create` is one function written once
  whose result is several constructors; they are told apart, but the compiler has one unit for them (see 8940).
- Acorn 8.16 settles after 20 rounds, 8 s of processor time on a loaded machine (5 s before). The Octane programs take
  0.5 to 2.7 s.
- An instance of a constructor that runs once is still not taken as made once, since a method may be called on it again.
- The type view shows more precise types in some places; one expectation of the 8869 test changed for that reason.
