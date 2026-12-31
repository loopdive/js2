---
id: 9690
title: "Properties that a program uses as variables, read from a global"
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
related: [9686, 9658, 9151]
assignee: "ttraenkler/claude-octane"
---

# Properties that a program uses as variables, read from a global

## Problem

Measured 2026-12-26 after #9686: box2d spends 25 % of its time in the generic property read, most of it for constants on function objects such as
`b2Settings.b2_linearSlop` and `b2Contact.e_touchingFlag`. #9151 folds such a constant where a statement at the top of the file stores it. box2d
stores them in functions that it keeps in an array and calls in a loop, so a read could come first as far as the analysis knows.

## Implementation Plan

1. `analysis/object-flow/objects.ts`: each object notes the accesses that store a property, or that something else stores it
   (`onlyStoringAccesses`): a built-in, a class, a literal.
2. `src/ir/classes/kept-properties.ts`: a property is kept where its object is one, code outside never gets it, no prototype has the
   property too, nothing deletes, freezes or defines it, and every store is a plain assignment to that object alone.
3. A read asks a global first, as for what instances inherit (`kept` in `sealed-members.ts`), and searches only where that holds nothing. Each of
   the assignments empties the global (`forget`, at the one place where the lowering handles a plain assignment to a property).
   So the global never needs the stored value in another form, and it is right for any value.

Code quality: the existing `kept` and `addGlobal` carry it; `unitAround` is shared with the literals.

## Result

box2d 20.0 -> 14.8 ms per run (minimum, 2026-12-26; V8 5.2). The other seven Octane programs run at the same speed (within 4 %, the noise of the box).

Checks: `tests/issue-9690-kept-properties.test.ts`; 185 random start-up programs agree with Node.

## On main

The figures above are from 2026-12-26, on branches that never landed by themselves. The change came to main together with
[9658](9658-names-of-one-run.md), which has the figures of 2026-12-31.
