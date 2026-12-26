---
id: 9395
title: "Direct calls of the methods that a derived class defines itself"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9045, 9150, 9383]
depends_on: [9383]
assignee: "ttraenkler/claude-unproven-types"
---

# Direct calls of the methods that a derived class defines itself

## Problem

In `class Idle extends Task { run(packet) { … } }` a call of `run` looks the method up and calls it in the general way,
although [9150](9150-sealed-classes.md) makes its instances structs. The scheduler of seven classes spends about half of its
time there (V8's profiler, 2026-12-25).

The analysis takes the instance for one with two possible prototypes, that of the class and that of its parent:
`AbstractObject.isAlways("prototype")` was false for the derived class. A store of a property that an object above fixes
can fail, so the rule there says that the property may be missing. But no store makes the `prototype` of a class: the
language defines it with the class.

## Implementation Plan

`isAlways` in `object-flow/objects.ts`: a property that the object was created with (`#always`) is there unless it is
removed. What is above matters only for a property that a store creates. No new state, and one condition less.

## Result

- All calls of the scheduler are direct: 26.8 to 18.5 ms, V8 12.2 (best of 9, WasmGC, a machine with other work).
- `tests/issue-9395-methods-of-derived-classes.test.ts`: the calls are direct over four classes and three levels, and
  programs that change, delete or replace methods and prototypes later answer as the engine does.
