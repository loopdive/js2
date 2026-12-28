---
id: 10050
title: "A conversion reaches only what becomes text"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8944, 9117, 9902, 10049]
---

# #10050 — A conversion reaches only what becomes text

## Problem

`table[object]`, `object < 3` and `` `${object}` `` convert the object: they call its `toString` or `valueOf`. The object
flow treated them like a built-in that takes everything out of its argument, so each object that the converted one holds,
directly or through others, counted as used in an unknown way. In Octane's Box2D a few keys and comparisons that can meet
an object (by the analysis, never at run time) reach nearly all 62 kinds of objects in this way.

## Implementation Plan

- `src/ir/analysis/object-flow/conversions.ts`: `Conversions` already knows what becomes text (`#becomeText`, #9902): the
  converted objects, and what arrays, errors and borrowed conversion methods take out of them. `reached()` asks it for
  operators and keys, and follows all that is held only for what a built-in function gets (`#given`).
- Reuse: no new walk and no new list of methods. `reached` and `#becomeText` share the handling of `+` (`isApart`).
- Quality: one cell more, the rest of the file keeps its shape.

## Result (2026-12-27, on the branch of #10049)

Octane's Box2D with #10051 on top gets layouts for 60 of its 62 kinds of objects, none before. One program that main had
wrong is right now: an object whose prototype is an array gets the text of that array.

Acceptance:

1. `tests/issue-10050-what-conversions-reach.test.ts`: an object keeps the layout of what it holds when a key, a
   comparison, a product or a template converts it; for 23 programs that do run a held method, the analysis says so (Node
   decides).
2. The speed guard's programs keep their speed.
