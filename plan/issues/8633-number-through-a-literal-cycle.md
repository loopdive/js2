---
id: 8633
title: "Prepared IR path: a number that goes through an object literal and back into its slot aborts the function"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8668]
related: [8049, 8391, 8492, 8508, 8668]
---

# #8633 — a number that goes through a literal and back into its slot aborts the function

## Problem

Both TypeScript programs were right before #8492 (main 692079df2a). They abort on main b7928fa208 and with #8668: "a
dynamic value flows into number without a conversion (ReturnStatement)". Measured 2026-12-23.

```ts
function count(n: number): number {
  let x = 0;
  for (let i = 0; i < n; i++) { const v = { x: x + 1 }; x = v.x; }
  return x;
}
function fib(n: number): number {
  let a = 0, b = 1;
  for (let i = 0; i < n; i++) { const p = { a: b, b: a + b }; a = p.a; b = p.b; }
  return a;
}
```

With `let x: number = 0` the first one is right since #8668. In JavaScript both are right too, but `x` is the dynamic
value there and each round boxes a number.

## Cause

`x` is dynamic if `v.x` is, `v.x` is planned as a number unless the literal stores the dynamic value, and the literal
stores `x`. `source-dynamic-locals.ts` finds the least set of dynamic locals, but the plan of a member read is asked
from outside of that set: while a plan is being made, a second question for it answers "dynamic" (#8668, part 4).

## Implementation Plan

To be written before the code. The direction: the plan of a member read takes part in the fixpoint. It starts as a
number, as a local starts as not dynamic, and is dropped when its property is found to hold the dynamic value.

**Quality criterion:** one solution for locals and member reads, no second fixpoint beside it.

**Correctness criterion:** both programs answer 5 and 13 with a number slot; the cycles of
`tests/issue-8668-object-literal-member-reads.test.ts` that hold a string at the end stay right.
