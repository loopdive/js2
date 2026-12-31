---
id: 9686
title: "Variables by their uses, and fields of receivers that can be null"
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
related: [9674, 9658, 9411, 9066]
assignee: "ttraenkler/claude-octane"
---

# Variables by their uses, and fields of receivers that can be null

## Problem

Measured 2026-12-26 on 17473beb38: box2d spends 11 % of its time in boxing numbers, half of it in `SolveVelocityConstraints`. Two causes:

1. A minified program uses one variable for an object and later for a number (`f=a.K; ... f=-(f.col1.y*n)`). Its slot holds the dynamic
   value, so the number is boxed, although no read can see both.
2. The receiver of a field access can be null or undefined, and is itself a dynamic value (`a.bodyA.m_angularVelocity`). The site tested for the
   struct and had the generic read as its other way. That way can only throw, but it gives a dynamic value, so the field's number was boxed to join it.

## Implementation Plan

1. `src/ir/passes/split-variables.ts`: a pass before `split-numbers.ts`. It joins the assignments that one read can see (union-find over
   `slot-ssa.ts`) and gives each such group a slot of its own. A group of which every assignment stores a boxed number gets an f64 slot. An
   assignment that no read sees is dropped. It shares `slotAccesses` and `grouped` with `number-homes.ts`.
2. `present-values.ts` `throwUnlessInstance`: one test of the struct, behind which the generic operation throws. What follows has a reference that every
   later access knows. `sealed-members.ts`, `sealed-calls.ts` and `proven-array-sites.ts` use it in place of the test for null and undefined
   followed by a second test for the struct. `seesNullish`, which kept the better way to receivers already known as references, goes away.

Code quality: one pass of one concern, no second way of testing receivers.

## Result

| box2d, ms per run (minimum, 2026-12-26) | |
| --- | --- |
| before (17473beb38) | 37.3 |
| variables by use | 34.1 |
| and receivers | 20.0 |
| V8 | 5.2 |

The module is 1 % smaller. The other seven Octane programs run at the same speed (within 4 %, which is the noise of the box).

Checks: `tests/issue-9686-variables-by-use.test.ts`, with random programs of variables that change what they hold
(`tests/helpers/random-variable-program.ts`): 232 of them agree with Node. Four more are refused, as before this change, for a
property access on a variable that TypeScript takes for a number.

## On main

The figures above are from 2026-12-26, on branches that never landed by themselves. The change came to main together with
[9658](9658-names-of-one-run.md), which has the figures of 2026-12-31. The pass works on the packed functions of main (#9853).
